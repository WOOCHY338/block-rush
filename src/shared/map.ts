// Map data format, (de)serialisation, validation and the compiled runtime Level.
import { TILE, T, IS_SOLID, IS_ONEWAY, IS_HAZARD, THEMES, BGMS, type ThemeId, type BgmId } from './tiles.ts';

export interface Mover {
  x: number; // tile x of left end at offset 0
  y: number; // tile y
  w: number; // width in tiles (1..6)
  axis: 'x' | 'y';
  dist: number; // travel distance in tiles (1..16), positive = right/down
  speed: number; // tiles per second (1..8)
}

/** Serialised map content (stored as JSON). */
export interface MapData {
  v: 1;
  w: number;
  h: number;
  tiles: string; // RLE: "<id>x<count>," runs in row-major order
  movers: Mover[];
}

export interface MapSettings {
  name: string;
  description: string;
  difficulty: number; // 1..5
  theme: ThemeId;
  bgm: BgmId;
  airJumps: number; // 0 or 1
  dashes: number; // 0 or 1: RUSH dash charges refilled on the ground
}

export const MAP_LIMITS = { minW: 20, maxW: 600, minH: 12, maxH: 80, maxMovers: 120 };
/** Bundled official maps may be wider than user maps (they never go through the DB size check). */
export const OFFICIAL_MAX_W = 1000;
const officialTiles = new Set<string>();
/** Called by officialMaps.ts: lets validateMapData accept exactly these bundled maps up to OFFICIAL_MAX_W. */
export function registerOfficialMap(d: MapData): MapData {
  officialTiles.add(d.w + ':' + d.h + ':' + d.tiles);
  return d;
}
export const NAME_MAX = 32;
export const DESC_MAX = 200;

export function encodeTiles(tiles: Uint8Array): string {
  const out: string[] = [];
  let i = 0;
  while (i < tiles.length) {
    const v = tiles[i];
    let n = 1;
    while (i + n < tiles.length && tiles[i + n] === v) n++;
    out.push(n === 1 ? v.toString(36) : v.toString(36) + 'x' + n.toString(36));
    i += n;
  }
  return out.join(',');
}

export function decodeTiles(s: string, size: number): Uint8Array {
  const tiles = new Uint8Array(size);
  if (!s) return tiles;
  let p = 0;
  for (const part of s.split(',')) {
    const xi = part.indexOf('x');
    const v = parseInt(xi < 0 ? part : part.slice(0, xi), 36) & 255;
    const n = xi < 0 ? 1 : parseInt(part.slice(xi + 1), 36);
    if (!Number.isFinite(n) || n <= 0) throw new Error('bad tile run');
    if (p + n > size) throw new Error('tile data overflow');
    tiles.fill(v, p, p + n);
    p += n;
  }
  return tiles;
}

export function emptyMap(w = 120, h = 24): MapData {
  const tiles = new Uint8Array(w * h);
  // floor of 3 rows
  for (let y = h - 3; y < h; y++) for (let x = 0; x < w; x++) tiles[y * w + x] = T.GROUND;
  tiles[(h - 4) * w + 3] = T.START;
  for (let y = h - 8; y < h - 3; y++) tiles[y * w + (w - 6)] = T.FINISH;
  return { v: 1, w, h, tiles: encodeTiles(tiles), movers: [] };
}

export function defaultSettings(): MapSettings {
  return { name: '새 맵', description: '', difficulty: 2, theme: 'meadow', bgm: 'rush', airJumps: 0, dashes: 0 };
}

export function sanitizeSettings(s: Partial<MapSettings> | undefined): MapSettings {
  const d = defaultSettings();
  if (!s) return d;
  const str = (v: unknown, max: number, def: string) =>
    typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').trim().slice(0, max) || def : def;
  return {
    name: str(s.name, NAME_MAX, d.name),
    description: typeof s.description === 'string' ? s.description.replace(/[\u0000-\u0009\u000b-\u001f]/g, '').slice(0, DESC_MAX) : '',
    difficulty: clampInt(s.difficulty, 1, 5, d.difficulty),
    theme: (THEMES as readonly string[]).includes(s.theme as string) ? (s.theme as ThemeId) : d.theme,
    bgm: (BGMS as readonly string[]).includes(s.bgm as string) ? (s.bgm as BgmId) : d.bgm,
    airJumps: clampInt(s.airJumps, 0, 1, 0),
    dashes: clampInt(s.dashes, 0, 1, 0),
  };
}

function clampInt(v: unknown, lo: number, hi: number, def: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : def;
  return Math.max(lo, Math.min(hi, n));
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

/** Structural validation (used by both editor before save/publish and server on write). */
export function validateMapData(data: unknown, forPublish: boolean): ValidationResult & { map?: MapData } {
  const errors: string[] = [];
  const d = data as MapData;
  if (!d || typeof d !== 'object') return { ok: false, errors: ['맵 데이터가 없습니다.'] };
  if (d.v !== 1) errors.push('지원하지 않는 맵 버전입니다.');
  const maxW = d.w > MAP_LIMITS.maxW && d.w <= OFFICIAL_MAX_W && officialTiles.has(d.w + ':' + d.h + ':' + d.tiles) ? OFFICIAL_MAX_W : MAP_LIMITS.maxW;
  if (!Number.isInteger(d.w) || d.w < MAP_LIMITS.minW || d.w > maxW) errors.push('맵 너비가 올바르지 않습니다.');
  if (!Number.isInteger(d.h) || d.h < MAP_LIMITS.minH || d.h > MAP_LIMITS.maxH) errors.push('맵 높이가 올바르지 않습니다.');
  if (errors.length) return { ok: false, errors };
  let tiles: Uint8Array;
  try {
    tiles = decodeTiles(String(d.tiles ?? ''), d.w * d.h);
  } catch {
    return { ok: false, errors: ['타일 데이터가 손상되었습니다.'] };
  }
  if (!Array.isArray(d.movers) || d.movers.length > MAP_LIMITS.maxMovers) errors.push('움직이는 발판 데이터가 올바르지 않습니다.');
  const movers: Mover[] = [];
  for (const m of Array.isArray(d.movers) ? d.movers : []) {
    if (!m || typeof m !== 'object') continue;
    const mv: Mover = {
      x: clampInt(m.x, 0, d.w - 1, 0),
      y: clampInt(m.y, 0, d.h - 1, 0),
      w: clampInt(m.w, 1, 6, 3),
      axis: m.axis === 'y' ? 'y' : 'x',
      dist: clampInt(m.dist, -16, 16, 4) || 4,
      speed: clampInt(m.speed, 1, 8, 3),
    };
    movers.push(mv);
  }
  let starts = 0;
  let finishes = 0;
  for (let i = 0; i < tiles.length; i++) {
    if (tiles[i] === T.START) starts++;
    else if (tiles[i] === T.FINISH) finishes++;
  }
  if (starts > 1) errors.push('시작 지점은 하나만 둘 수 있습니다.');
  if (forPublish) {
    if (starts === 0) errors.push('시작 지점이 없습니다.');
    if (finishes === 0) errors.push('결승선이 없습니다.');
  }
  return {
    ok: errors.length === 0,
    errors,
    map: { v: 1, w: d.w, h: d.h, tiles: encodeTiles(tiles), movers },
  };
}

/** Non-blocking design warnings (shown in the editor). */
export function mapWarnings(tiles: Uint8Array): string[] {
  const out: string[] = [];
  let a = 0, b = 0;
  for (let i = 0; i < tiles.length; i++) {
    if (tiles[i] === T.PORTAL_A) a++;
    else if (tiles[i] === T.PORTAL_B) b++;
  }
  if (a % 2) out.push('짝이 없는 주황 포털이 하나 있어요. (마지막 하나는 작동하지 않아요)');
  if (b % 2) out.push('짝이 없는 보라 포털이 하나 있어요. (마지막 하나는 작동하지 않아요)');
  return out;
}

// ---------------------------------------------------------------------------
// Runtime level

export class Level {
  readonly w: number;
  readonly h: number;
  readonly tiles: Uint8Array;
  readonly movers: Mover[];
  readonly startX: number; // px, bottom-centre of start tile
  readonly startY: number;
  readonly pxW: number;
  readonly pxH: number;
  readonly checkpoints: { tx: number; ty: number }[] = [];
  readonly finishX: number; // px x of the left-most finish tile (for progress)
  /** Portal pairing: tile index -> destination tile index (same colour, row-major 1st<->2nd, 3rd<->4th). */
  readonly portals = new Map<number, number>();
  /** True if the map uses any BLOCK RUSH gimmick tile (ids 30+). */
  readonly gimmicks: boolean = false;

  constructor(data: MapData) {
    this.w = data.w;
    this.h = data.h;
    this.tiles = decodeTiles(data.tiles, data.w * data.h);
    this.movers = data.movers.map((m) => ({ ...m }));
    this.pxW = this.w * TILE;
    this.pxH = this.h * TILE;
    let sx = 2, sy = this.h - 4;
    let fx = Infinity;
    const pa: number[] = [], pb: number[] = [];
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        const t = this.tiles[y * this.w + x];
        if (t >= 30 && t < 50) this.gimmicks = true;
        if (t === T.PORTAL_A) pa.push(y * this.w + x);
        else if (t === T.PORTAL_B) pb.push(y * this.w + x);
        if (t === T.START) { sx = x; sy = y; }
        else if (t === T.CHECKPOINT) this.checkpoints.push({ tx: x, ty: y });
        else if (t === T.FINISH && x < fx) fx = x;
      }
    }
    this.startX = sx * TILE + TILE / 2;
    this.startY = (sy + 1) * TILE;
    this.finishX = fx === Infinity ? this.pxW : fx * TILE;
    for (const list of [pa, pb]) {
      for (let i = 0; i + 1 < list.length; i += 2) {
        this.portals.set(list[i], list[i + 1]);
        this.portals.set(list[i + 1], list[i]);
      }
    }
  }

  get(tx: number, ty: number): number {
    if (tx < 0 || tx >= this.w || ty < 0 || ty >= this.h) return 0;
    return this.tiles[ty * this.w + tx];
  }

  /** Side walls are solid, above and below the map are open. */
  solid(tx: number, ty: number): boolean {
    if (tx < 0 || tx >= this.w) return true;
    if (ty < 0 || ty >= this.h) return false;
    return IS_SOLID[this.tiles[ty * this.w + tx]] === 1;
  }

  oneWay(tx: number, ty: number): boolean {
    if (tx < 0 || tx >= this.w || ty < 0 || ty >= this.h) return false;
    return IS_ONEWAY[this.tiles[ty * this.w + tx]] === 1;
  }

  hazard(tx: number, ty: number): number {
    const t = this.get(tx, ty);
    return IS_HAZARD[t] ? t : 0;
  }
}

// ---------------------------------------------------------------------------
// Moving platforms: position is a pure function of the race tick (deterministic, no trig).

export function moverPeriod(m: Mover): number {
  // ticks for a full back-and-forth
  return Math.max(2, Math.round((Math.abs(m.dist) * 2 * 60) / m.speed));
}

export function moverOffset(m: Mover, tick: number): number {
  const P = moverPeriod(m);
  let ph = (tick % P) / P;
  if (ph < 0) ph += 1;
  const tri = ph < 0.5 ? ph * 2 : 2 - ph * 2;
  const e = tri * tri * (3 - 2 * tri);
  return e * m.dist * TILE;
}

/** Top-left pixel position of a mover at a tick. */
export function moverPos(m: Mover, tick: number): { x: number; y: number } {
  const o = moverOffset(m, tick);
  return m.axis === 'x' ? { x: m.x * TILE + o, y: m.y * TILE } : { x: m.x * TILE, y: m.y * TILE + o };
}

export const MOVER_THICK = 6; // px collision thickness from the top
