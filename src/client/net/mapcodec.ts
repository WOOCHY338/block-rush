// Compact encodings for Supabase free tier storage/egress:
//  - map data: JSON MapData → deflate-raw → base64, prefixed 'z1:' (falls back to 'j1:' + JSON)
//  - mini preview: a 64×28 tile-class window around the start, RLE'd into a short string
//    ('m1:'), rendered client-side instead of storing thumbnail images.
import { decodeTiles, type MapData } from '../../shared/map.ts';
import { T, IS_SOLID, IS_ONEWAY, IS_HAZARD, IS_DECO, type ThemeId } from '../../shared/tiles.ts';

// ---------------------------------------------------------------------------- base64

function bytesToB64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const blob = new Blob([bytes as BlobPart]);
  const buf = await new Response(blob.stream().pipeThrough(stream)).arrayBuffer();
  return new Uint8Array(buf);
}

const hasStreams = () => typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';

// ---------------------------------------------------------------------------- map data

export async function compressMap(data: MapData): Promise<string> {
  const json = JSON.stringify(data);
  if (!hasStreams()) return 'j1:' + json;
  const z = await pipe(new TextEncoder().encode(json), new CompressionStream('deflate-raw'));
  return 'z1:' + bytesToB64(z);
}

export async function decompressMap(s: string): Promise<MapData> {
  if (s.startsWith('z1:')) {
    if (!hasStreams()) throw new Error('이 브라우저는 압축된 맵을 열 수 없어요.');
    const raw = await pipe(b64ToBytes(s.slice(3)), new DecompressionStream('deflate-raw'));
    return JSON.parse(new TextDecoder().decode(raw)) as MapData;
  }
  if (s.startsWith('j1:')) return JSON.parse(s.slice(3)) as MapData;
  return JSON.parse(s) as MapData;
}

// ---------------------------------------------------------------------------- mini preview

export const MINI_W = 64;
export const MINI_H = 28;

/** Cell classes of the mini preview. */
export const MC = { EMPTY: 0, SOLID: 1, ONEWAY: 2, HAZARD: 3, GIMMICK: 4, START: 5, FINISH: 6, CHECKPOINT: 7, MOVER: 8 } as const;

function classOf(t: number): number {
  if (!t || IS_DECO[t]) return MC.EMPTY;
  if (t === T.START) return MC.START;
  if (t === T.FINISH) return MC.FINISH;
  if (t === T.CHECKPOINT) return MC.CHECKPOINT;
  if (IS_HAZARD[t]) return MC.HAZARD;
  if (IS_SOLID[t]) return MC.SOLID;
  if (IS_ONEWAY[t]) return MC.ONEWAY;
  return MC.GIMMICK;
}

export interface Mini { w: number; h: number; cells: Uint8Array }

/** Build the preview grid: a window around the start point (like the pixel thumbnail, but 4× wider). */
export function buildMini(data: MapData): Mini {
  const tiles = decodeTiles(data.tiles, data.w * data.h);
  const w = Math.min(MINI_W, data.w), h = Math.min(MINI_H, data.h);
  let sx = 0, sy = data.h - 4;
  const si = tiles.indexOf(T.START);
  if (si >= 0) { sx = si % data.w; sy = Math.floor(si / data.w); }
  const x0 = Math.max(0, Math.min(data.w - w, sx - 12));
  const y0 = Math.max(0, Math.min(data.h - h, sy - h + 8));
  const cells = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) cells[y * w + x] = classOf(tiles[(y0 + y) * data.w + x0 + x]);
  for (const m of data.movers ?? []) {
    for (let k = 0; k < m.w; k++) {
      const x = m.x + k - x0, y = m.y - y0;
      if (x >= 0 && x < w && y >= 0 && y < h && !cells[y * w + x]) cells[y * w + x] = MC.MOVER;
    }
  }
  return { w, h, cells };
}

/** 'm1:<w>x<h>:' + runs of <class letter A..I><decimal count if > 1>. */
export function encodeMini(data: MapData): string {
  const m = buildMini(data);
  let out = `m1:${m.w}x${m.h}:`;
  let i = 0;
  while (i < m.cells.length) {
    const v = m.cells[i];
    let n = 1;
    while (i + n < m.cells.length && m.cells[i + n] === v) n++;
    out += String.fromCharCode(65 + v) + (n > 1 ? n : '');
    i += n;
  }
  return out;
}

export function decodeMini(s: string | null | undefined): Mini | null {
  const mm = /^m1:(\d+)x(\d+):([A-Z0-9]*)$/.exec(s ?? '');
  if (!mm) return null;
  const w = Number(mm[1]), h = Number(mm[2]);
  if (!(w > 0 && h > 0 && w <= 256 && h <= 128)) return null;
  const cells = new Uint8Array(w * h);
  const re = /([A-Z])(\d*)/g;
  let p = 0;
  let r: RegExpExecArray | null;
  while ((r = re.exec(mm[3]))) {
    const v = r[1].charCodeAt(0) - 65;
    const n = r[2] ? Number(r[2]) : 1;
    if (p + n > cells.length) return null;
    cells.fill(v, p, p + n);
    p += n;
  }
  return p === cells.length ? { w, h, cells } : null;
}

// ---------------------------------------------------------------------------- mini rendering (browser only)

const SKY: Record<string, [string, string, string]> = {
  // [sky top, sky bottom, solid]
  meadow: ['#5fb6f0', '#b6e6ff', '#5b8f3a'],
  cave: ['#1d1a2c', '#3a3350', '#6b5a48'],
  volcano: ['#3a1424', '#a8442c', '#5a3a36'],
  ice: ['#8fc8f0', '#e4f6ff', '#7aa8d0'],
  factory: ['#2a3040', '#55607a', '#6c7280'],
  night: ['#0c1030', '#2c3070', '#3e4a7a'],
  sakura: ['#a8cdec', '#ffdcd4', '#c86a94'],
  neon: ['#0b1226', '#562a66', '#2ab8b4'],
  desert: ['#7ab4c8', '#fab46c', '#a86a3a'],
  abyss: ['#1c8498', '#0c3c58', '#2a7a84'],
  outskirts: ['#321c4a', '#e87048', '#6e4c4c'],
};
const CLS_COLORS: Record<number, string> = {
  [MC.ONEWAY]: '#c99a5b',
  [MC.HAZARD]: '#e8e8f0',
  [MC.GIMMICK]: '#ffd34a',
  [MC.START]: '#55ee88',
  [MC.FINISH]: '#ffffff',
  [MC.CHECKPOINT]: '#55ddf5',
  [MC.MOVER]: '#d8a060',
};

const urlCache = new Map<string, string>();

/** Render a mini string into a 256×112 PNG data URL (cached). Null outside the browser. */
export function miniDataURL(mini: string | null | undefined, theme: ThemeId | string): string | null {
  if (!mini || typeof document === 'undefined') return null;
  const key = theme + '|' + mini;
  const hit = urlCache.get(key);
  if (hit) return hit;
  const m = decodeMini(mini);
  if (!m) return null;
  try {
    const S = 4, W = MINI_W * S, H = MINI_H * S;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d')!;
    const [top, bottom, solid] = SKY[theme] ?? SKY.meadow;
    const grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, top); grad.addColorStop(1, bottom);
    g.fillStyle = grad;
    g.fillRect(0, 0, W, H);
    const ox = Math.floor((MINI_W - m.w) / 2) * S, oy = (MINI_H - m.h) * S;
    for (let y = 0; y < m.h; y++) {
      for (let x = 0; x < m.w; x++) {
        const v = m.cells[y * m.w + x];
        if (!v) continue;
        const px = ox + x * S, py = oy + y * S;
        if (v === MC.SOLID) {
          g.fillStyle = solid;
          g.fillRect(px, py, S, S);
          if (y === 0 || m.cells[(y - 1) * m.w + x] !== MC.SOLID) { g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(px, py, S, 1); }
        } else if (v === MC.ONEWAY || v === MC.MOVER) {
          g.fillStyle = CLS_COLORS[v];
          g.fillRect(px, py, S, 2);
        } else if (v === MC.HAZARD) {
          g.fillStyle = CLS_COLORS[v];
          g.fillRect(px + 1, py + 1, 2, 3);
        } else if (v === MC.FINISH) {
          g.fillStyle = (x + y) % 2 ? '#ffffff' : '#202020';
          g.fillRect(px, py, S, S);
        } else {
          g.fillStyle = CLS_COLORS[v] ?? '#ffd34a';
          g.fillRect(px, py, S, S);
        }
      }
    }
    const url = c.toDataURL('image/png');
    if (urlCache.size > 300) urlCache.clear();
    urlCache.set(key, url);
    return url;
  } catch {
    return null;
  }
}
