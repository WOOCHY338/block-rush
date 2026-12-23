// BLOCK RUSH — procedural pixel art for the game WORLD.
// Tilesets (6 themes), markers, jump pads, moving platforms and parallax backgrounds.
//
// Everything is generated once in code (pixel maps + seeded procedural drawing) and cached
// in offscreen canvases. No Math.random at draw time: identical inputs => identical pixels.
//
// Conventions
// - Tiles are 16x16, 1px grid, no anti-aliasing, light from the top-left.
// - Solid terrain has a dark outline on exposed sides so it always reads against the background.
// - Hazards use one theme-independent, high-contrast palette (white steel + red base + dark outline).
// - Decorations sit on the bottom row of their tile and use selective (non-black) outlines so they
//   read as scenery, never as gameplay.

import { T, THEMES, type ThemeId } from '../../../shared/tiles.ts';

// ---------------------------------------------------------------------------------------------
// Low level helpers (private — independent of canvas.ts)

type Rng = () => number;

function rng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function ri(r: Rng, lo: number, hi: number): number {
  return lo + Math.floor(r() * (hi - lo + 1));
}

/** '#rrggbb' -> little-endian RGBA uint32 as used by ImageData. */
function hx(h: string, a = 255): number {
  const n = parseInt(h.slice(1), 16);
  return ((a << 24) | ((n & 0xff) << 16) | (n & 0xff00) | ((n >> 16) & 0xff)) >>> 0;
}

function mod(a: number, m: number): number {
  return ((a % m) + m) % m;
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

/** Tiny pixel buffer. Optional horizontal wrap for seamless parallax strips. */
class PB {
  w: number;
  h: number;
  d: Uint32Array;
  wrap: boolean;
  constructor(w: number, h: number, wrap = false) {
    this.w = w;
    this.h = h;
    this.d = new Uint32Array(w * h);
    this.wrap = wrap;
  }
  idx(x: number, y: number): number {
    x = Math.floor(x);
    y = Math.floor(y);
    if (y < 0 || y >= this.h) return -1;
    if (this.wrap) x = mod(x, this.w);
    else if (x < 0 || x >= this.w) return -1;
    return y * this.w + x;
  }
  set(x: number, y: number, c: number): void {
    const i = this.idx(x, y);
    if (i >= 0) this.d[i] = c;
  }
  get(x: number, y: number): number {
    const i = this.idx(x, y);
    return i >= 0 ? this.d[i] : 0;
  }
  solidAt(x: number, y: number): boolean {
    return this.get(x, y) >>> 24 === 255;
  }
  rect(x: number, y: number, w: number, h: number, c: number): void {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c);
  }
  /** set only where something opaque already is */
  paint(x: number, y: number, c: number): void {
    if (this.solidAt(x, y)) this.set(x, y, c);
  }
  toCanvas(): HTMLCanvasElement {
    const c = makeCanvas(this.w, this.h);
    const g = c.getContext('2d')!;
    const id = g.createImageData(this.w, this.h);
    new Uint32Array(id.data.buffer).set(this.d);
    g.putImageData(id, 0, 0);
    return c;
  }
}

/** Adds a 1px outline (4-neighbourhood) around opaque pixels. */
function outline(b: PB, c: number): void {
  const pts: number[] = [];
  for (let y = 0; y < b.h; y++)
    for (let x = 0; x < b.w; x++) {
      if (b.solidAt(x, y)) continue;
      if (b.solidAt(x - 1, y) || b.solidAt(x + 1, y) || b.solidAt(x, y - 1) || b.solidAt(x, y + 1)) pts.push(x, y);
    }
  for (let i = 0; i < pts.length; i += 2) b.set(pts[i], pts[i + 1], c);
}

/** Draws a pixel map (rows of chars). '.' / missing palette entries are transparent. */
function drawMap(b: PB, rows: string[], pal: Record<string, number | undefined>, ox = 0, oy = 0): void {
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y];
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch === '.') continue;
      const c = pal[ch];
      if (c !== undefined && c !== 0) b.set(ox + x, oy + y, c);
    }
  }
}

const cache = new Map<string, HTMLCanvasElement>();
function cached(key: string, make: () => HTMLCanvasElement): HTMLCanvasElement {
  let c = cache.get(key);
  if (!c) {
    c = make();
    cache.set(key, c);
  }
  return c;
}

function themeIdx(t: ThemeId): number {
  const i = THEMES.indexOf(t);
  return i < 0 ? 0 : i;
}

function seedOf(t: ThemeId, kind: number, v: number): number {
  return (themeIdx(t) + 1) * 7919 + kind * 104729 + v * 31337 + 17;
}

// ---------------------------------------------------------------------------------------------
// Palettes

interface TerrainPal {
  out: number; // exposed-edge outline
  f: number[]; // interior fill ramp: [darkest, dark, mid, light]
  t: number[]; // surface ramp: [dark, mid, light, highlight]
  peb: number[]; // pebble light/dark
  x: number[]; // theme extras (glow, tips, hazard stripes...)
  k: number[]; // BLOCK ramp [dark, mid, light, highlight]
  kSeam: number; // block seam colour when neighbour exists
  p: number[]; // PLATFORM ramp [dark, mid, light, highlight]
  pAcc: number; // platform accent (moss, trim, nail...)
}

const TP: Record<ThemeId, TerrainPal> = {
  meadow: {
    out: hx('#1c1420'),
    f: [hx('#3a2422'), hx('#56362b'), hx('#714832'), hx('#8d5f3d')],
    t: [hx('#24603a'), hx('#3c9440'), hx('#69c24a'), hx('#a8e868')],
    peb: [hx('#a6927a'), hx('#6e5c4c')],
    x: [],
    k: [hx('#5a3420'), hx('#8a5530'), hx('#b77a42'), hx('#e0a860')],
    kSeam: hx('#3e2418'),
    p: [hx('#4e2e1c'), hx('#8a5530'), hx('#b77a42'), hx('#e6b26a')],
    pAcc: hx('#c9ced8'),
  },
  cave: {
    out: hx('#0a0b16'),
    f: [hx('#1e2135'), hx('#2b304a'), hx('#3a4062'), hx('#50587e')],
    t: [hx('#1f4c46'), hx('#2f7a5e'), hx('#55a874'), hx('#98dc96')],
    peb: [hx('#6c7598'), hx('#2b304a')],
    x: [hx('#55ddf5'), hx('#2a6a8a')],
    k: [hx('#2a2e46'), hx('#454c6e'), hx('#5d6690'), hx('#8590b8')],
    kSeam: hx('#1a1c2e'),
    p: [hx('#2a2e46'), hx('#4a5276'), hx('#66709a'), hx('#9aa4c8')],
    pAcc: hx('#55a874'),
  },
  volcano: {
    out: hx('#0e0609'),
    f: [hx('#181116'), hx('#251b22'), hx('#342730'), hx('#4a3842')],
    t: [hx('#3a2a2e'), hx('#58403e'), hx('#7a5c52'), hx('#a8846c')],
    peb: [hx('#5e4a52'), hx('#1c1418')],
    x: [hx('#b8341f'), hx('#ff7a2e'), hx('#ffc84a'), hx('#fff3b0'), hx('#5a1a18')],
    k: [hx('#1c1218'), hx('#2e2028'), hx('#43303a'), hx('#6a4c58')],
    kSeam: hx('#120a0e'),
    p: [hx('#1e1418'), hx('#3a2a30'), hx('#55404a'), hx('#7a5e66')],
    pAcc: hx('#ff7a2e'),
  },
  ice: {
    out: hx('#132045'),
    f: [hx('#1e3466'), hx('#2a4b8a'), hx('#3866ac'), hx('#5487cc')],
    t: [hx('#8fb0dc'), hx('#c9def5'), hx('#eaf4ff'), hx('#ffffff')],
    peb: [hx('#86b4e6'), hx('#203a72')],
    x: [hx('#bfe6ff')],
    k: [hx('#3a78c0'), hx('#6aaae0'), hx('#a6d8f6'), hx('#f0fbff')],
    kSeam: hx('#2a5a9a'),
    p: [hx('#2e5c9e'), hx('#6aa4dc'), hx('#a6d4f4'), hx('#f4fcff')],
    pAcc: hx('#ffffff'),
  },
  factory: {
    out: hx('#0c0e14'),
    f: [hx('#232834'), hx('#2f3542'), hx('#3d4555'), hx('#535d72')],
    t: [hx('#3d4555'), hx('#6c788e'), hx('#98a4ba'), hx('#cdd6e4')],
    peb: [hx('#6c788e'), hx('#1a1e28')],
    x: [hx('#ffd65c'), hx('#d69a2e'), hx('#26221e')],
    k: [hx('#2c3a44'), hx('#43606a'), hx('#5f8590'), hx('#9cc2c6')],
    kSeam: hx('#1a242c'),
    p: [hx('#2a3040'), hx('#56607a'), hx('#7d88a2'), hx('#b8c2d6')],
    pAcc: hx('#ffd65c'),
  },
  night: {
    out: hx('#07071a'),
    f: [hx('#1b1834'), hx('#262248'), hx('#332e60'), hx('#453e7c')],
    t: [hx('#163a48'), hx('#1f5a5c'), hx('#33806e'), hx('#5aa890')],
    peb: [hx('#5e5a96'), hx('#1b1834')],
    x: [hx('#d4f4ff'), hx('#7fe8ff'), hx('#3a5a96')],
    k: [hx('#2a2650'), hx('#433d78'), hx('#5c559c'), hx('#8a84c6')],
    kSeam: hx('#18163a'),
    p: [hx('#2e2034'), hx('#5c4258'), hx('#80607a'), hx('#ae8aa4')],
    pAcc: hx('#ffd65c'),
  },
};

interface ThemeColors {
  sky: string;
  accent: string;
  dust: string;
  dark: string;
}
const INFO: Record<ThemeId, ThemeColors> = {
  meadow: { sky: '#7fcdf2', accent: '#a8e868', dust: '#c8a77c', dark: '#1c1420' },
  cave: { sky: '#12152c', accent: '#55ddf5', dust: '#7c86a8', dark: '#0a0b16' },
  volcano: { sky: '#4e1430', accent: '#ff7a2e', dust: '#8a6a62', dark: '#0e0609' },
  ice: { sky: '#bcdcf4', accent: '#bfe6ff', dust: '#eaf4ff', dark: '#132045' },
  factory: { sky: '#4a4a52', accent: '#ffd65c', dust: '#9aa4b8', dark: '#0c0e14' },
  night: { sky: '#101a3a', accent: '#7fe8ff', dust: '#6a6a9a', dark: '#07071a' },
};

export function themeInfo(theme: ThemeId): { sky: string; accent: string; dust: string; dark: string } {
  return { ...(INFO[theme] ?? INFO.meadow) };
}

// ---------------------------------------------------------------------------------------------
// Neighbour mask

/**
 * GROUND / BLOCK: bit1 = solid above, 2 = solid right, 4 = solid below, 8 = solid left
 *   (solid = GROUND or BLOCK; outside the map left/right counts as solid, above/below as empty).
 * PLATFORM: bit2 / bit8 = right / left neighbour is a PLATFORM or a solid tile (no end cap there).
 */
export function computeMask(get: (tx: number, ty: number) => number, w: number, h: number, tx: number, ty: number): number {
  const self = get(tx, ty);
  const solid = (x: number, y: number): boolean => {
    if (x < 0 || x >= w) return true;
    if (y < 0 || y >= h) return false;
    const t = get(x, y);
    return t === T.GROUND || t === T.BLOCK;
  };
  if (self === T.PLATFORM) {
    const conn = (x: number): boolean => {
      if (x < 0 || x >= w) return false;
      const t = get(x, ty);
      return t === T.PLATFORM || t === T.GROUND || t === T.BLOCK;
    };
    return (conn(tx + 1) ? 2 : 0) | (conn(tx - 1) ? 8 : 0);
  }
  return (solid(tx, ty - 1) ? 1 : 0) | (solid(tx + 1, ty) ? 2 : 0) | (solid(tx, ty + 1) ? 4 : 0) | (solid(tx - 1, ty) ? 8 : 0);
}

// ---------------------------------------------------------------------------------------------
// GROUND

function lump(b: PB, cx: number, cy: number, rx: number, ry: number, hi: number, sh: number, body: number): void {
  const inside = (x: number, y: number) => ((x - cx) * (x - cx)) / (rx * rx) + ((y - cy) * (y - cy)) / (ry * ry) <= 1;
  for (let y = cy - ry; y <= cy + ry; y++)
    for (let x = cx - rx; x <= cx + rx; x++) {
      if (!inside(x, y)) continue;
      const edge = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
      if (!edge) {
        if (body) b.set(x, y, body);
        continue;
      }
      const dx = x - cx;
      const dy = y - cy;
      const k = dx * 0.7 + dy;
      if (k < -0.8) b.set(x, y, hi);
      else if (k > 0.8) b.set(x, y, sh);
    }
}

function texDirt(b: PB, r: Rng, P: TerrainPal): void {
  const f = P.f;
  for (let i = 0; i < 4; i++) b.set(ri(r, 1, 14), ri(r, 3, 14), f[1]);
  if (r() < 0.6) b.set(ri(r, 1, 14), ri(r, 3, 14), f[3]);
  const n = r() < 0.55 ? 1 : 0;
  for (let i = 0; i < n; i++) {
    const x = ri(r, 2, 11);
    const y = ri(r, 5, 11);
    b.set(x + 1, y, P.peb[0]);
    b.set(x, y + 1, P.peb[0]);
    b.set(x + 1, y + 1, P.peb[1]);
    b.set(x + 2, y + 1, P.peb[1]);
    b.set(x + 1, y + 2, f[0]);
    b.set(x + 2, y + 2, f[0]);
  }
  const sy = ri(r, 6, 13);
  const sx = ri(r, 1, 9);
  for (let k = 0; k < 4; k++) b.set(sx + k, sy, f[1]);
  b.set(sx + 1, sy - 1, f[3]);
}

function texRock(b: PB, r: Rng, P: TerrainPal): void {
  const f = P.f;
  const n = 2 + (r() < 0.4 ? 1 : 0);
  for (let i = 0; i < n; i++) {
    lump(b, ri(r, 3, 12), ri(r, 4, 12), ri(r, 2, 4), ri(r, 2, 3), f[3], f[1], 0);
  }
  for (let i = 0; i < 5; i++) b.set(ri(r, 1, 14), ri(r, 3, 14), f[1]);
  for (let i = 0; i < 2; i++) b.set(ri(r, 1, 14), ri(r, 3, 14), f[3]);
}

function texIce(b: PB, r: Rng, P: TerrainPal): void {
  const f = P.f;
  // facets: two darker diagonal fracture lines and bright shine streaks
  const fx0 = ri(r, 0, 12);
  for (let i = 0; i < 6; i++) b.set(fx0 + i, 15 - i - ri(r, 0, 0), f[1]);
  for (let s = 0; s < 2; s++) {
    const x = ri(r, 2, 11);
    const y = ri(r, 6, 13);
    const len = ri(r, 2, 4);
    for (let i = 0; i < len; i++) b.set(x + i, y - i, f[3]);
  }
  for (let i = 0; i < 4; i++) b.set(ri(r, 1, 14), ri(r, 4, 14), f[1]);
  if (r() < 0.6) {
    const x = ri(r, 3, 12);
    const y = ri(r, 6, 12);
    b.set(x, y, P.x[0]);
  }
}

function texMetal(b: PB, r: Rng, P: TerrainPal, v: number): void {
  const f = P.f;
  // panel bevel (continuous across tiles: dark right/bottom seam, light left/top)
  for (let i = 0; i < 16; i++) {
    b.set(i, 0, f[3]);
    b.set(0, i, f[3]);
    b.set(i, 15, f[0]);
    b.set(15, i, f[0]);
  }
  const rivet = (x: number, y: number) => {
    b.set(x, y, f[3]);
    b.set(x + 1, y + 1, f[0]);
    b.set(x + 1, y, f[1]);
  };
  rivet(2, 2);
  rivet(12, 2);
  rivet(2, 12);
  rivet(12, 12);
  const kind = v & 3;
  if (kind === 0) {
    for (let k = 0; k < 3; k++) {
      for (let x = 4; x <= 11; x++) {
        b.set(x, 5 + k * 3, f[0]);
        b.set(x, 6 + k * 3, f[3]);
      }
    }
  } else if (kind === 1) {
    const x = ri(r, 4, 9);
    const y = ri(r, 5, 10);
    for (let i = 0; i < 4; i++) b.set(x + i, y + (i >> 1), f[1]);
    b.set(ri(r, 4, 11), ri(r, 4, 11), f[1]);
  } else if (kind === 2) {
    // small inset hatch
    for (let x = 5; x <= 10; x++) {
      b.set(x, 5, f[0]);
      b.set(x, 10, f[3]);
    }
    for (let y = 5; y <= 10; y++) {
      b.set(5, y, f[0]);
      b.set(10, y, f[3]);
    }
    b.set(7, 7, f[1]);
    b.set(8, 8, f[1]);
  }
}

/** Surface caps. Return the depth (rows) used so side edges know where the cap ends. */
function capGrass(b: PB, r: Rng, P: TerrainPal, tips: number): number {
  const [g0, g1, g2, g3] = P.t;
  let maxD = 0;
  let prev = 5;
  for (let x = 0; x < 16; x++) {
    b.set(x, 0, P.out);
    b.set(x, 1, r() < 0.16 ? g2 : g3);
    b.set(x, 2, r() < 0.2 ? g3 : g2);
    b.set(x, 3, r() < 0.15 ? g2 : g1);
    let d = prev + (r() < 0.5 ? (r() < 0.5 ? -1 : 1) : 0);
    d = Math.max(4, Math.min(6, d));
    if (r() < 0.12) d = 7;
    prev = Math.min(d, 6);
    for (let y = 4; y < d; y++) b.set(x, y, g1);
    b.set(x, d, g0);
    b.set(x, d + 1, P.f[1]);
    maxD = Math.max(maxD, d + 1);
  }
  if (tips) {
    const n = 2 + (r() < 0.5 ? 1 : 0);
    for (let i = 0; i < n; i++) {
      const x = ri(r, 1, 14);
      b.set(x, 1, tips);
      if (r() < 0.5) b.set(x, 2, P.t[3]);
    }
  }
  return maxD;
}

function capSnow(b: PB, r: Rng, P: TerrainPal): number {
  const [s0, s1, s2, s3] = P.t;
  const ph = r() * 6.28;
  let maxD = 0;
  for (let x = 0; x < 16; x++) {
    b.set(x, 0, P.out);
    b.set(x, 1, s3);
    b.set(x, 2, r() < 0.12 ? s3 : s2);
    b.set(x, 3, s2);
    let d = 4 + Math.round(1.2 + 1.2 * Math.sin(x * 0.85 + ph));
    if (r() < 0.1) d++;
    for (let y = 4; y < d; y++) b.set(x, y, s1);
    b.set(x, d, s0);
    b.set(x, d + 1, P.f[1]);
    maxD = Math.max(maxD, d + 1);
  }
  return maxD;
}

function capScorch(b: PB, r: Rng, P: TerrainPal, v: number): number {
  const [s0, s1, s2, s3] = P.t;
  const [gDim, gMid, gHot, gCore] = P.x;
  for (let x = 0; x < 16; x++) {
    b.set(x, 0, P.out);
    b.set(x, 1, r() < 0.2 ? s2 : s3);
    b.set(x, 2, s2);
    b.set(x, 3, r() < 0.3 ? s2 : s1);
    const d = 4 + (r() < 0.45 ? 1 : 0);
    for (let y = 4; y < d; y++) b.set(x, y, s1);
    b.set(x, d, s0);
  }
  const n = 1 + (v & 1);
  for (let c = 0; c < n; c++) {
    let x = ri(r, 2, 13);
    const len = ri(r, 4, 7);
    for (let i = 0; i < len; i++) {
      const y = 2 + i;
      const t = i / (len - 1);
      const col = t < 0.15 || t > 0.85 ? gDim : t > 0.35 && t < 0.65 ? gHot : gMid;
      b.set(x, y, col);
      if (i === Math.floor(len / 2) && len > 5) b.set(x, y, gCore);
      if (r() < 0.35) x += r() < 0.5 ? -1 : 1;
      x = Math.max(1, Math.min(14, x));
    }
  }
  return 6;
}

function capMetal(b: PB, P: TerrainPal): number {
  const [m0, , m2, m3] = P.t;
  const [yel, yelD, blk] = P.x;
  for (let x = 0; x < 16; x++) {
    b.set(x, 0, P.out);
    b.set(x, 1, m3);
    b.set(x, 2, m2);
    for (let y = 3; y <= 5; y++) {
      const on = mod(x - y, 8) < 4;
      b.set(x, y, on ? (y === 5 ? yelD : yel) : blk);
    }
    b.set(x, 6, m0);
    b.set(x, 7, P.f[0]);
  }
  return 7;
}

function groundTile(theme: ThemeId, mask: number, v: number): HTMLCanvasElement {
  const P = TP[theme];
  const f = P.f;
  const b = new PB(16, 16);
  const r = rng(seedOf(theme, 1, v));
  b.rect(0, 0, 16, 16, f[2]);
  if (theme === 'meadow' || theme === 'night') texDirt(b, r, P);
  else if (theme === 'cave' || theme === 'volcano') texRock(b, r, P);
  else if (theme === 'ice') texIce(b, r, P);
  else texMetal(b, r, P, v);
  if (theme === 'night' && (v & 7) === 3) {
    const x = ri(r, 4, 11);
    const y = ri(r, 7, 12);
    b.set(x, y, P.x[1]);
    b.set(x - 1, y, P.x[2]);
    b.set(x, y + 1, P.x[2]);
  }
  if (theme === 'volcano' && (v & 3) === 1) {
    const x = ri(r, 3, 12);
    const y = ri(r, 8, 13);
    b.set(x, y, P.x[4]);
    b.set(x + 1, y, P.x[0]);
  }

  const top = !(mask & 1);
  const right = !(mask & 2);
  const bottom = !(mask & 4);
  const left = !(mask & 8);

  let capD = 0;
  let wrapC = 0;
  if (top) {
    if (theme === 'meadow') capD = capGrass(b, r, P, 0);
    else if (theme === 'night') capD = capGrass(b, r, P, P.x[0]);
    else if (theme === 'cave') capD = capGrass(b, r, P, 0);
    else if (theme === 'ice') capD = capSnow(b, r, P);
    else if (theme === 'volcano') capD = capScorch(b, r, P, v);
    else capD = capMetal(b, P);
    wrapC = theme === 'factory' ? 0 : P.t[0];
  }

  const y0 = top ? capD : 0;
  if (left) {
    for (let y = 0; y < 16; y++) b.set(0, y, P.out);
    for (let y = Math.max(1, y0); y < 15; y++) b.set(1, y, theme === 'factory' ? f[3] : f[3]);
    if (top && wrapC) {
      b.set(1, capD, wrapC);
      b.set(1, capD + 1, wrapC);
      if (theme === 'ice') b.set(1, capD + 2, P.t[1]);
    }
  }
  if (right) {
    for (let y = 0; y < 16; y++) b.set(15, y, P.out);
    for (let y = Math.max(1, y0); y < 15; y++) b.set(14, y, f[0]);
    if (top && wrapC) {
      b.set(14, capD, wrapC);
      b.set(14, capD + 1, wrapC);
    }
  }
  if (bottom) {
    for (let x = 0; x < 16; x++) b.set(x, 15, P.out);
    for (let x = left ? 1 : 0; x < (right ? 15 : 16); x++) b.set(x, 14, f[0]);
    if (theme === 'ice') {
      // tiny icicle hints along the underside
      const r2 = rng(seedOf(theme, 9, v));
      for (let i = 0; i < 2; i++) {
        const x = ri(r2, 3, 12);
        b.set(x, 13, P.x[0]);
        b.set(x, 14, f[3]);
      }
    }
  }
  // rounded outer corners
  if (top && left) {
    b.set(0, 0, 0);
    b.set(1, 0, 0);
    b.set(0, 1, 0);
    b.set(1, 1, P.out);
  }
  if (top && right) {
    b.set(15, 0, 0);
    b.set(14, 0, 0);
    b.set(15, 1, 0);
    b.set(14, 1, P.out);
  }
  if (bottom && left) {
    b.set(0, 15, 0);
    b.set(1, 15, 0);
    b.set(0, 14, 0);
    b.set(1, 14, P.out);
  }
  if (bottom && right) {
    b.set(15, 15, 0);
    b.set(14, 15, 0);
    b.set(15, 14, 0);
    b.set(14, 14, P.out);
  }
  return b.toCanvas();
}

// ---------------------------------------------------------------------------------------------
// BLOCK

function blockCrate(b: PB, P: TerrainPal, steel: boolean): void {
  const [k0, k1, k2, k3] = P.k;
  b.rect(0, 0, 16, 16, k2);
  for (let i = 1; i <= 14; i++) {
    b.set(i, 1, k3);
    b.set(1, i, k3);
    b.set(i, 14, k0);
    b.set(14, i, k0);
  }
  b.set(1, 14, k2);
  b.set(14, 1, k2);
  // recessed inner panel
  b.rect(3, 3, 10, 10, k1);
  for (let i = 3; i <= 12; i++) {
    b.set(i, 3, k0);
    b.set(3, i, k0);
  }
  if (!steel) {
    for (let y = 4; y <= 12; y++) {
      b.set(6, y, k0);
      b.set(9, y, k0);
    }
    // diagonal brace
    for (let i = 0; i < 10; i++) {
      const x = 3 + i;
      const y = 12 - i;
      b.set(x, y, k3);
      if (x + 1 <= 12) b.set(x + 1, y, k2);
      if (y + 1 <= 12 && x + 1 <= 12) b.set(x + 1, y + 1, k0);
    }
    // nails
    const nail = P.pAcc;
    b.set(2, 2, nail);
    b.set(13, 2, nail);
    b.set(2, 13, nail);
    b.set(13, 13, nail);
  } else {
    for (let i = 0; i < 10; i++) {
      b.set(3 + i, 3 + i, k3);
      b.set(12 - i, 3 + i, k3);
      if (4 + i <= 12) b.set(4 + i, 3 + i, k0);
      if (11 - i >= 3) b.set(11 - i, 3 + i, k2);
    }
    const riv = (x: number, y: number) => {
      b.set(x, y, k3);
      b.set(x + 1, y, k1);
    };
    riv(2, 2);
    riv(12, 2);
    riv(2, 13);
    riv(12, 13);
    b.set(7, 1, P.pAcc);
    b.set(8, 1, P.pAcc);
  }
}

function blockBrick(b: PB, r: Rng, P: TerrainPal): void {
  const [k0, k1, k2, k3] = P.k;
  b.rect(0, 0, 16, 16, P.kSeam);
  const brick = (x0: number, y0: number, w: number, h: number) => {
    const alt = r() < 0.3;
    for (let y = y0; y < y0 + h; y++)
      for (let x = x0; x < x0 + w; x++) {
        if (x < 0 || x > 15) continue;
        let c = alt ? k1 : k2;
        if (y === y0) c = k3;
        else if (x === x0) c = alt ? k2 : k3;
        else if (y === y0 + h - 1 || x === x0 + w - 1) c = k0;
        b.set(x, y, c);
      }
    if (r() < 0.5) b.set(ri(r, x0 + 2, x0 + w - 3), ri(r, y0 + 2, y0 + h - 3), k1);
  };
  // two courses, running bond: course A seams at x=7/15, course B at 3/11
  brick(0, 0, 7, 7);
  brick(8, 0, 7, 7);
  brick(-4, 8, 7, 7);
  brick(4, 8, 7, 7);
  brick(12, 8, 7, 7);
}

function blockIce(b: PB, P: TerrainPal): void {
  const [k0, k1, k2, k3] = P.k;
  b.rect(0, 0, 16, 16, k1);
  b.rect(2, 2, 12, 12, k2);
  for (let i = 1; i <= 14; i++) {
    b.set(i, 1, k3);
    b.set(1, i, k3);
    b.set(i, 14, k0);
    b.set(14, i, k0);
  }
  // shine streaks
  for (let i = 0; i < 6; i++) {
    b.set(4 + i, 9 - i, k3);
    b.set(5 + i, 9 - i, k3);
  }
  for (let i = 0; i < 3; i++) b.set(8 + i, 12 - i, k3);
  b.set(3, 3, hx('#ffffff'));
  b.set(11, 11, k1);
  b.set(12, 10, k1);
}

function blockTile(theme: ThemeId, mask: number, v: number): HTMLCanvasElement {
  const P = TP[theme];
  const b = new PB(16, 16);
  const r = rng(seedOf(theme, 2, v));
  if (theme === 'meadow') blockCrate(b, P, false);
  else if (theme === 'factory') blockCrate(b, P, true);
  else if (theme === 'ice') blockIce(b, P);
  else blockBrick(b, r, P);
  const top = !(mask & 1);
  const right = !(mask & 2);
  const bottom = !(mask & 4);
  const left = !(mask & 8);
  const crate = theme === 'meadow' || theme === 'factory' || theme === 'ice';
  for (let i = 0; i < 16; i++) {
    if (top) b.set(i, 0, P.out);
    else if (crate) b.set(i, 0, P.kSeam);
    if (bottom) b.set(i, 15, P.out);
    else if (crate) b.set(i, 15, P.kSeam);
    if (left) b.set(0, i, P.out);
    else if (crate) b.set(0, i, P.kSeam);
    if (right) b.set(15, i, P.out);
    else if (crate) b.set(15, i, P.kSeam);
  }
  if (top && left) b.set(0, 0, 0);
  if (top && right) b.set(15, 0, 0);
  if (bottom && left) b.set(0, 15, 0);
  if (bottom && right) b.set(15, 15, 0);
  if (theme === 'cave' && top) {
    // moss on exposed brick tops
    const m = TP.cave.t;
    for (let x = 1; x < 15; x++) if (r() < 0.55) b.set(x, 1, r() < 0.5 ? m[2] : m[1]);
  }
  if (theme === 'night' && top) {
    const m = TP.night.t;
    for (let x = 1; x < 15; x++) if (r() < 0.45) b.set(x, 1, m[2]);
  }
  if (theme === 'ice' && top) {
    const s = TP.ice.t;
    for (let x = 1; x < 15; x++) {
      b.set(x, 1, s[3]);
      b.set(x, 2, r() < 0.6 ? s[2] : s[1]);
    }
  }
  return b.toCanvas();
}

// ---------------------------------------------------------------------------------------------
// PLATFORM (one-way, top 5 rows)

function platformTile(theme: ThemeId, mask: number, v: number): HTMLCanvasElement {
  const P = TP[theme];
  const [p0, p1, p2, p3] = P.p;
  const b = new PB(16, 16);
  const r = rng(seedOf(theme, 3, v));
  const capR = !(mask & 2);
  const capL = !(mask & 8);
  for (let x = 0; x < 16; x++) {
    b.set(x, 0, P.out);
    b.set(x, 1, p3);
    b.set(x, 2, p2);
    b.set(x, 3, p1);
    b.set(x, 4, P.out);
  }
  if (theme === 'meadow' || theme === 'night') {
    // planks with grain and a seam
    for (let x = 0; x < 16; x++) if (r() < 0.25) b.set(x, 2, p1);
    for (let y = 1; y <= 3; y++) b.set(7, y, p0);
    b.set(8, 1, p2);
    b.set(5, 3, P.pAcc === 0 ? p0 : p0);
  } else if (theme === 'cave') {
    for (let x = 0; x < 16; x++) {
      if (r() < 0.5) b.set(x, 1, r() < 0.5 ? P.t[2] : P.t[1]);
      if (r() < 0.2) b.set(x, 3, p0);
    }
    for (let y = 1; y <= 3; y++) b.set(9, y, p0);
    // moss drip
    const x = ri(r, 3, 12);
    b.set(x, 4, P.t[1]);
    b.set(x, 5, P.t[1]);
    if (r() < 0.5) b.set(x, 6, P.t[0]);
  } else if (theme === 'volcano') {
    for (let x = 0; x < 16; x++) if (r() < 0.2) b.set(x, 2, p1);
    for (let y = 1; y <= 3; y++) b.set(8, y, p0);
    if ((v & 1) === 0) {
      const x = ri(r, 2, 13);
      b.set(x, 3, P.x[0]);
      b.set(x + 1, 3, P.x[1]);
    }
  } else if (theme === 'ice') {
    for (let x = 0; x < 16; x++) if (r() < 0.2) b.set(x, 2, p3);
    const n = 1 + (r() < 0.5 ? 1 : 0);
    for (let i = 0; i < n; i++) {
      const x = ri(r, 2, 12);
      const len = ri(r, 2, 4);
      for (let k = 0; k < len; k++) {
        b.set(x, 5 + k, k === len - 1 ? p2 : p1);
        if (k < len - 2) b.set(x + 1, 5 + k, p0);
      }
      b.set(x - 1, 5, p2);
    }
  } else {
    // factory grating
    for (let x = 0; x < 16; x++) b.set(x, 2, x % 3 === 0 ? p2 : p0);
    for (let x = 0; x < 16; x++) if (x % 3 === 1) b.set(x, 3, p0);
  }
  if (capL) {
    b.set(0, 0, 0);
    b.set(0, 4, 0);
    for (let y = 1; y <= 3; y++) b.set(0, y, P.out);
    b.set(1, 1, p3);
    b.set(1, 2, p3);
    b.set(1, 3, p2);
    if (theme === 'factory') {
      b.set(1, 2, P.pAcc);
      b.set(2, 2, P.pAcc);
      b.set(1, 3, P.x[1]);
      b.set(2, 3, P.x[1]);
    } else if (theme === 'meadow' || theme === 'night') {
      b.set(2, 2, P.pAcc === 0 ? p0 : (theme === 'meadow' ? P.pAcc : p0));
    }
  }
  if (capR) {
    b.set(15, 0, 0);
    b.set(15, 4, 0);
    for (let y = 1; y <= 3; y++) b.set(15, y, P.out);
    b.set(14, 2, p1);
    b.set(14, 3, p0);
    if (theme === 'factory') {
      b.set(13, 2, P.pAcc);
      b.set(14, 2, P.pAcc);
      b.set(13, 3, P.x[1]);
      b.set(14, 3, P.x[1]);
    } else if (theme === 'meadow') {
      b.set(13, 2, P.pAcc);
    }
  }
  return b.toCanvas();
}

// ---------------------------------------------------------------------------------------------
// SPIKES — universal, high-contrast palette (consistent with hazardBox: spikes fill the half
// of the tile on their base side).

const SPK = {
  out: hx('#120a16'),
  hi: hx('#ffffff'),
  lit: hx('#e9eef6'),
  mid: hx('#b9c3d6'),
  sh: hx('#7a84a0'),
  base: hx('#ff6475'),
  baseD: hx('#b8344f'),
};

function spikeTile(id: number): HTMLCanvasElement {
  // local coords: u along the base (0..15), v = distance from the base (0 = tile edge).
  const b = new PB(16, 16);
  const map = (u: number, v: number): [number, number] => {
    switch (id) {
      case T.SPIKE_DOWN:
        return [u, v];
      case T.SPIKE_LEFT:
        return [15 - v, u];
      case T.SPIKE_RIGHT:
        return [v, u];
      default:
        return [u, 15 - v];
    }
  };
  const put = (u: number, v: number, c: number) => {
    const [x, y] = map(u, v);
    b.set(x, y, c);
  };
  const widths = [7, 5, 5, 3, 3, 1, 1]; // rows v=1..7 (half widths*2+1)
  const centers = [4, 11];
  for (const cx of centers) {
    for (let i = 0; i < widths.length; i++) {
      const v = 1 + i;
      const hw = (widths[i] - 1) >> 1;
      for (let du = -hw; du <= hw; du++) {
        const c = du < 0 ? SPK.lit : du === 0 ? SPK.mid : SPK.sh;
        put(cx + du, v, c);
      }
    }
    put(cx - 1, 3, SPK.hi);
    put(cx, 6, SPK.hi);
  }
  // base plate
  for (let u = 1; u <= 14; u++) put(u, 0, u % 4 === 0 ? SPK.baseD : SPK.base);
  // outline: compute in screen space
  outline(b, SPK.out);
  // close the base plate ends against the tile edge
  put(0, 0, SPK.out);
  put(15, 0, SPK.out);
  return b.toCanvas();
}

// ---------------------------------------------------------------------------------------------
// JUMP PAD

export function getPadSprite(theme: ThemeId, squash: number): HTMLCanvasElement {
  const q = Math.max(0, Math.min(4, Math.round((Number.isFinite(squash) ? squash : 0) * 4)));
  return cached(`pad|${theme}|${q}`, () => {
    const b = new PB(16, 16);
    const P = TP[theme];
    const out = hx('#140c12');
    const yel = hx('#ffd65c');
    const yelL = hx('#fff2b0');
    const ora = hx('#e8902a');
    const oraD = hx('#a85a1e');
    const sprL = hx('#e4e8f0');
    const sprD = hx('#8890a4');
    const plateY = 10 + [0, 1, 2, 2, 3][q];
    // base (theme metal/stone tint)
    const baseC = theme === 'factory' || theme === 'ice' ? P.p[1] : P.k[1];
    const baseL = theme === 'factory' || theme === 'ice' ? P.p[2] : P.k[2];
    b.rect(3, 14, 10, 2, baseC);
    for (let x = 3; x <= 12; x++) b.set(x, 14, baseL);
    // spring between plate bottom and base
    for (let y = plateY + 2; y <= 13; y++) {
      const z = (y - plateY) & 1;
      b.set(6 + z, y, sprL);
      b.set(9 - z, y, sprL);
      b.set(7 - z, y, sprD);
      b.set(8 + z, y, sprD);
    }
    // top plate
    for (let x = 2; x <= 13; x++) {
      b.set(x, plateY, x < 5 ? yelL : yel);
      b.set(x, plateY + 1, x % 3 === 0 ? oraD : ora);
    }
    outline(b, out);
    return b.toCanvas();
  });
}

// ---------------------------------------------------------------------------------------------
// CHECKPOINT (16x16, pole on the left, flag to the right, sits on the tile bottom)

export function getCheckpointSprite(theme: ThemeId, active: boolean, frame: number): HTMLCanvasElement {
  const f = active ? mod(Math.floor(frame), 4) : 0;
  return cached(`cp|${theme}|${active ? 1 : 0}|${f}`, () => {
    const b = new PB(16, 16);
    const P = TP[theme];
    const out = hx('#120c16');
    const poleL = hx('#f2f5fa');
    const poleD = hx('#9eadc4');
    const flag = active
      ? [hx('#b8ffdc'), hx('#58e6a5'), hx('#2a9e78')]
      : [hx('#c4ccda'), hx('#8a96ae'), hx('#5c6680')];
    // stone foot
    b.rect(2, 14, 6, 2, P.k[1]);
    for (let x = 2; x <= 7; x++) b.set(x, 14, P.k[2]);
    // pole
    for (let y = 2; y <= 13; y++) {
      b.set(4, y, poleL);
      b.set(5, y, poleD);
    }
    b.set(4, 1, active ? hx('#ffd65c') : poleD);
    b.set(5, 1, active ? hx('#e8a83a') : poleD);
    // flag
    const wave = active ? [0, 1, 1, 0][f] : 0;
    const drop = active ? 0 : 3;
    const len = active ? 8 : 6;
    for (let i = 0; i < len; i++) {
      const x = 6 + i;
      const off = active ? (((i + f) >> 1) & 1) === 1 ? 1 : 0 : i >> 2;
      const top = 2 + drop + off;
      const h = active ? 5 - (i >= len - 2 ? 1 : 0) : 5 - (i >> 1);
      for (let k = 0; k < h; k++) {
        const c = k === 0 ? flag[0] : k === h - 1 ? flag[2] : flag[1];
        b.set(x, top + k + (i === len - 1 ? wave : 0), c);
      }
    }
    if (active) {
      // emblem tick
      b.set(8, 5 + ((f >> 1) & 1), flag[0]);
      b.set(9, 6, flag[0]);
    }
    outline(b, out);
    return b.toCanvas();
  });
}

// ---------------------------------------------------------------------------------------------
// FINISH (stackable checkered banner with a gold post)

export function getFinishSprite(frame: number): HTMLCanvasElement {
  const f = mod(Math.floor(frame), 8);
  return cached(`fin|${f}`, () => {
    const b = new PB(16, 16);
    const out = hx('#120c16');
    const gold = hx('#ffd65c');
    const goldD = hx('#c08a2a');
    const goldL = hx('#fff2b0');
    const wht = hx('#f2f5fa');
    const whtS = hx('#c8d0de');
    const blk = hx('#1f2433');
    const blkS = hx('#2e3448');
    // post
    for (let y = 0; y < 16; y++) {
      b.set(1, y, out);
      b.set(2, y, goldL);
      b.set(3, y, gold);
      b.set(4, y, goldD);
    }
    if ((f & 3) === 0) b.set(2, (f * 2) & 15, hx('#ffffff'));
    // banner cloth: 10 px wide checker (5x4 squares); a soft fold ripples down the cloth
    for (let y = 0; y < 16; y++) {
      const fold = mod(y - f * 2, 16);
      for (let i = 0; i < 10; i++) {
        const x = 5 + i;
        const white = ((i < 5 ? 0 : 1) + ((y >> 2) & 1)) % 2 === 0;
        let c = white ? wht : blk;
        const shaded = (fold < 3 && i >= 3 && i <= 7) || i === 9;
        if (shaded) c = white ? whtS : blkS;
        if (fold === 3 && i >= 4 && i <= 6 && white) c = hx('#ffffff');
        b.set(x, y, c);
      }
      b.set(15, y, out);
    }
    return b.toCanvas();
  });
}

// ---------------------------------------------------------------------------------------------
// START marker: glowing pad with a double chevron pointing right

function startSprite(): HTMLCanvasElement {
  return cached('start', () => {
    const b = new PB(16, 16);
    const out = hx('#0c1220');
    const cy = hx('#55ddf5');
    const cyL = hx('#d6f8ff');
    const cyD = hx('#2a8cb0');
    const plate = hx('#3a4a66');
    const plateL = hx('#5a6e90');
    // plate
    for (let x = 2; x <= 13; x++) {
      b.set(x, 13, cyL);
      b.set(x, 14, x % 2 === 0 ? cy : cyD);
      b.set(x, 15, plate);
    }
    b.set(2, 15, plateL);
    // two solid arrow heads >> (filled triangles, lit from the top)
    const tri = (x0: number) => {
      for (let i = 0; i < 4; i++) {
        for (let y = 4 + i; y <= 10 - i; y++) {
          const c = y === 4 + i ? cyL : y === 10 - i ? cyD : cy;
          b.set(x0 + i, y, c);
        }
      }
    };
    tri(3);
    tri(8);
    outline(b, out);
    // soft glow pixels
    const glow = hx('#55ddf5', 70);
    for (let x = 3; x <= 12; x++) if (!b.solidAt(x, 11)) b.set(x, 11, glow);
    return b.toCanvas();
  });
}

// ---------------------------------------------------------------------------------------------
// DECORATIONS

interface DecoRamps {
  fol: number[]; // foliage light, mid, dark
  stone: number[];
  wood: number[];
  metal: number[];
  light: number[]; // bright, glow
  cap: number[]; // mushroom cap light, mid, dark
  spot: number;
  pet: number[]; // petals light, dark
  ctr: number;
  cry: number[]; // crystal light, mid, dark
  sign: number[]; // sign board light, mid, dark
  paint: number;
  out: number;
  snow: number[]; // [snow, snow shade] or []
  berry: number;
}

const DR: Record<ThemeId, DecoRamps> = {
  meadow: {
    fol: [hx('#94dc5c'), hx('#4ea640'), hx('#2b6a34')],
    stone: [hx('#bdb6a8'), hx('#8c8478'), hx('#5c554e')],
    wood: [hx('#c8945a'), hx('#94643a'), hx('#5e3e26')],
    metal: [hx('#c9ced8'), hx('#8b93a6'), hx('#4e5468')],
    light: [hx('#fff8d0'), hx('#ffd65c')],
    cap: [hx('#ff8a78'), hx('#e2464f'), hx('#9a2a3a')],
    spot: hx('#fff4ea'),
    pet: [hx('#ffffff'), hx('#ffc2d6')],
    ctr: hx('#ffd65c'),
    cry: [hx('#d8fff0'), hx('#6fe0b8'), hx('#2e9a80')],
    sign: [hx('#d8a468'), hx('#a8723f'), hx('#6a4426')],
    paint: hx('#fff4dc'),
    out: hx('#2a1e22'),
    snow: [],
    berry: hx('#ff5a6a'),
  },
  cave: {
    fol: [hx('#86d0a0'), hx('#3f8a6a'), hx('#225048')],
    stone: [hx('#8a94b6'), hx('#5c6488'), hx('#383d5c')],
    wood: [hx('#a07a5a'), hx('#6e5040'), hx('#463228')],
    metal: [hx('#9aa3bd'), hx('#626a85'), hx('#3c4158')],
    light: [hx('#e0fcff'), hx('#55ddf5')],
    cap: [hx('#a8fff0'), hx('#3ccab8'), hx('#1f7880')],
    spot: hx('#e0fff8'),
    pet: [hx('#d6c0ff'), hx('#8f6ae0')],
    ctr: hx('#f0e8ff'),
    cry: [hx('#e8faff'), hx('#7fd8ff'), hx('#3a74c8')],
    sign: [hx('#a07a5a'), hx('#6e5040'), hx('#463228')],
    paint: hx('#9af0ff'),
    out: hx('#10121f'),
    snow: [],
    berry: hx('#55ddf5'),
  },
  volcano: {
    fol: [hx('#9a8a80'), hx('#6a5a54'), hx('#3e3236')],
    stone: [hx('#6e5a66'), hx('#4a3a46'), hx('#2a1f2a')],
    wood: [hx('#6e4a3a'), hx('#4a3028'), hx('#2a1c1a')],
    metal: [hx('#9a8f98'), hx('#655c66'), hx('#3e3540')],
    light: [hx('#fff3b0'), hx('#ff9a3c')],
    cap: [hx('#ffc070'), hx('#ff6a2e'), hx('#a8301e')],
    spot: hx('#fff0c0'),
    pet: [hx('#ffd84a'), hx('#ff6a2e')],
    ctr: hx('#fff6c8'),
    cry: [hx('#ffe0c0'), hx('#ff7a4a'), hx('#b02c44')],
    sign: [hx('#6e4a3a'), hx('#4a3028'), hx('#2a1c1a')],
    paint: hx('#ff9a3c'),
    out: hx('#120a0e'),
    snow: [],
    berry: hx('#ff7a2e'),
  },
  ice: {
    fol: [hx('#eefaff'), hx('#a6d0ec'), hx('#6494c4')],
    stone: [hx('#a8bcda'), hx('#7a90b8'), hx('#4c5f8c')],
    wood: [hx('#a8846c'), hx('#765846'), hx('#4a3832')],
    metal: [hx('#d0dcf0'), hx('#90a2c4'), hx('#5a6a90')],
    light: [hx('#ffffff'), hx('#9ff0ff')],
    cap: [hx('#b8ecff'), hx('#5aa8e8'), hx('#2f64b0')],
    spot: hx('#ffffff'),
    pet: [hx('#ffffff'), hx('#a8e4ff')],
    ctr: hx('#55ddf5'),
    cry: [hx('#ffffff'), hx('#b8ecff'), hx('#5c9ee0')],
    sign: [hx('#a8846c'), hx('#765846'), hx('#4a3832')],
    paint: hx('#eaf6ff'),
    out: hx('#22355e'),
    snow: [hx('#ffffff'), hx('#cfe2f7')],
    berry: hx('#ff6475'),
  },
  factory: {
    fol: [hx('#a2c86c'), hx('#5c8a48'), hx('#36563a')],
    stone: [hx('#a8a49c'), hx('#76726c'), hx('#4a4844')],
    wood: [hx('#c89858'), hx('#946a3c'), hx('#5c4128')],
    metal: [hx('#c4ccd8'), hx('#7c889c'), hx('#4a5266')],
    light: [hx('#fffbe0'), hx('#ffd65c')],
    cap: [hx('#d8b890'), hx('#a8805a'), hx('#6a4c38')],
    spot: hx('#f2e6d0'),
    pet: [hx('#ff9a8a'), hx('#e2505a')],
    ctr: hx('#ffd65c'),
    cry: [hx('#fffbd8'), hx('#ffd65c'), hx('#c08a2a')],
    sign: [hx('#7c889c'), hx('#4a5266'), hx('#2c3240')],
    paint: hx('#ffd65c'),
    out: hx('#14161e'),
    snow: [],
    berry: hx('#ff6475'),
  },
  night: {
    fol: [hx('#62bca4'), hx('#2e7a6e'), hx('#1c4652')],
    stone: [hx('#7070a4'), hx('#4a4a76'), hx('#2c2c4e')],
    wood: [hx('#8a6a7a'), hx('#5e4658'), hx('#3a2a3c')],
    metal: [hx('#a0a6cc'), hx('#5e6490'), hx('#383c60')],
    light: [hx('#fff8d8'), hx('#ffd65c')],
    cap: [hx('#ecc0ff'), hx('#a860e8'), hx('#5a2c96')],
    spot: hx('#fff0ff'),
    pet: [hx('#eef6ff'), hx('#a8c4ff')],
    ctr: hx('#fff0a0'),
    cry: [hx('#f4e8ff'), hx('#b890ff'), hx('#6448c0')],
    sign: [hx('#8a6a7a'), hx('#5e4658'), hx('#3a2a3c')],
    paint: hx('#d4f4ff'),
    out: hx('#0c0c1e'),
    snow: [],
    berry: hx('#ffd65c'),
  },
};

interface DecoDef {
  rows: string[];
  pal: (d: DecoRamps) => Record<string, number | undefined>;
  outline: boolean;
}

const pad16 = (rows: string[]): string[] => {
  const r = rows.map((s) => (s + '................').slice(0, 16));
  while (r.length < 16) r.unshift('................');
  return r.slice(-16);
};

const snowPal = (d: DecoRamps) => ({ s: d.snow[0], t: d.snow[1] });

const DECOS: Record<number, DecoDef> = {
  [T.DECO_GRASS]: {
    outline: false,
    rows: pad16([
      '.......a........',
      '..a....ab...a...',
      '..ab..bb...ab...',
      '...b.abb.a..b.a.',
      '.a.bbbbcbbb.bb..',
      '..bbcbbcbcbbcb..',
      '.bcccbcccccccbc.',
    ]),
    pal: (d) => ({ a: d.fol[0], b: d.fol[1], c: d.fol[2] }),
  },
  [T.DECO_FLOWER]: {
    outline: false,
    rows: pad16([
      '....d...........',
      '...dge..........',
      '....e......d....',
      '....b.....dge...',
      '....b......e....',
      '..a.b.......b...',
      '..bab..a....b...',
      '...bb..b..a.b.a.',
      '....b.ab...bb.b.',
      '...cbbbc...cbcc.',
      '..ccccccc.ccccc.',
    ]),
    pal: (d) => ({ a: d.fol[0], b: d.fol[1], c: d.fol[2], d: d.pet[0], e: d.pet[1], g: d.ctr }),
  },
  [T.DECO_ROCK]: {
    outline: true,
    rows: pad16([
      '.....ssss.......',
      '....saaabt......',
      '...aaabbbbc.....',
      '..aabbbbbbcc.st.',
      '..abbbbbbbcc.ab.',
      '.abbbbbbcccc.bc.',
      '.bbbbbbcccccbbc.',
    ]),
    pal: (d) => ({ a: d.stone[0], b: d.stone[1], c: d.stone[2], ...snowPal(d) }),
  },
  [T.DECO_SIGN]: {
    outline: true,
    rows: pad16([
      '.ssssssssss.....',
      '.dddddddddde....',
      '.deeeeeeeeeee...',
      '.deeeeehheeeee..',
      '.dehhhhhhhheeee.',
      '.deeeeehheeeee..',
      '.deeeeeeeeeee...',
      '.fffffffffff....',
      '.....df.........',
      '.....df.........',
      '.....df.........',
      '.....df.........',
      '....dfff........',
    ]),
    pal: (d) => ({ d: d.sign[0], e: d.sign[1], f: d.sign[2], h: d.paint, ...snowPal(d) }),
  },
  [T.DECO_BUSH]: {
    outline: true,
    rows: pad16([
      '......ssss......',
      '....ssaaabss....',
      '...saaaabbbbs...',
      '..saaabbbbbbbc..',
      '..aabbgbbbbbbc..',
      '.aabbbbbbbgbbcc.',
      '.abbbbbbbbbbccc.',
      '.bbbgbbbbbcbccc.',
      '..bbcccbcccccc..',
    ]),
    pal: (d) => ({ a: d.fol[0], b: d.fol[1], c: d.fol[2], g: d.berry, ...snowPal(d) }),
  },
  [T.DECO_MUSHROOM]: {
    outline: true,
    rows: pad16([
      '......ddde......',
      '....ddhddeee....',
      '...dhhhddeeee...',
      '..ddhdddeeeeef..',
      '..ffffffffffff..',
      '.....abbb..ddd..',
      '.....abbb.ddhee.',
      '.....abbb.fffff.',
      '....aabbbb..ab..',
      '....abbbbb..ab..',
    ]),
    pal: (d) => ({ d: d.cap[0], e: d.cap[1], f: d.cap[2], h: d.spot, a: hx('#fff4e6'), b: hx('#d8c8b4') }),
  },
  [T.DECO_LAMP]: {
    outline: true,
    rows: pad16([
      '................',
      '......bbbb......',
      '.....baaaab.....',
      '.....lcggcl.....',
      '.....lghggl.....',
      '.....lggggl.....',
      '.....lcggcl.....',
      '.....bbbbbb.....',
      '.......bc.......',
      '.......bc.......',
      '.......bc.......',
      '.......bc.......',
      '.......bc.......',
      '.......bc.......',
      '......abbc......',
      '.....abbbcc.....',
    ]),
    pal: (d) => ({ a: d.metal[0], b: d.metal[1], c: d.metal[2], g: d.light[1], h: d.light[0] }),
  },
  [T.DECO_CRYSTAL]: {
    outline: true,
    rows: pad16([
      '........d.......',
      '.......dhe......',
      '.......dhee.....',
      '...d...dhee.....',
      '..dhe..ddhe.....',
      '..dhe..ddee..d..',
      '..dhee.ddeef.de.',
      '..ddee.ddeef.de.',
      '.ddeeefddeefdee.',
      '.dddeeffddeffee.',
      '..ffffffffffff..',
      '...cccccccccc...',
    ]),
    pal: (d) => ({ d: d.cry[0], e: d.cry[1], f: d.cry[2], h: hx('#ffffff'), c: d.stone[1] }),
  },
};

// Theme-specific shape overrides
const DECO_OVERRIDE: Partial<Record<ThemeId, Record<number, DecoDef>>> = {
  volcano: {
    [T.DECO_BUSH]: {
      outline: false,
      rows: pad16([
        '....b.....b.....',
        '....b..a..b..b..',
        '.b...b.b.b..b...',
        '..b..b.b.b.b....',
        '...b.bbbbbb.....',
        '....bbbcbb..g...',
        '.....bcbb.......',
        '......cb........',
        '.....cccc.......',
      ]),
      pal: (d) => ({ a: d.fol[0], b: d.fol[1], c: d.fol[2], g: d.berry }),
    },
    [T.DECO_GRASS]: {
      outline: false,
      rows: pad16([
        '..a.......a.....',
        '..b..a....b..a..',
        '...b.b...b...b..',
        '.a.bbb.a.bb.b...',
        '..bcbbcbcbcbc...',
        '.ccccbcccccccb..',
      ]),
      pal: (d) => ({ a: d.fol[0], b: d.fol[1], c: d.fol[2] }),
    },
  },
  factory: {
    [T.DECO_ROCK]: {
      outline: true,
      rows: pad16([
        '.....aaaab......',
        '....abbbbbc.....',
        '....aggggbc.....',
        '....abbbbbc.....',
        '....aggggbc.ab..',
        '....abbbbbc.bc..',
        '...cccccccccccc.',
      ]),
      pal: (d) => ({ a: d.metal[0], b: d.metal[1], c: d.metal[2], g: hx('#d86a3a') }),
    },
    [T.DECO_BUSH]: {
      outline: true,
      rows: pad16([
        '.....aab........',
        '...aabbbba.ab...',
        '..aabbbbbbbbbc..',
        '..abbbgbbbbbcc..',
        '...bbbbbbbbcc...',
        '..mmmmmmmmmmmm..',
        '..nnnnnnnnnnnn..',
        '..nmmnnnnnnmmn..',
        '..nnnnnnnnnnnn..',
      ]),
      pal: (d) => ({ a: d.fol[0], b: d.fol[1], c: d.fol[2], g: d.berry, m: d.metal[0], n: d.metal[1] }),
    },
  },
};

function decoTile(theme: ThemeId, id: number): HTMLCanvasElement | null {
  const def = DECO_OVERRIDE[theme]?.[id] ?? DECOS[id];
  if (!def) return null;
  const d = DR[theme];
  const b = new PB(16, 16);
  const pal = def.pal(d);
  drawMap(b, def.rows, pal);
  // glow halo ('l') drawn semi-transparent
  if (id === T.DECO_LAMP) {
    const halo = (d.light[1] & 0x00ffffff) | (90 << 24);
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 16; x++) if (def.rows[y][x] === 'l') b.set(x, y, halo >>> 0);
  }
  if (def.outline) {
    // outline but never over the semi-transparent halo
    const pts: number[] = [];
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 16; x++) {
        if (b.get(x, y) !== 0) continue;
        if (b.solidAt(x - 1, y) || b.solidAt(x + 1, y) || b.solidAt(x, y - 1) || b.solidAt(x, y + 1)) pts.push(x, y);
      }
    for (let i = 0; i < pts.length; i += 2) if (pts[i + 1] < 16) b.set(pts[i], pts[i + 1], d.out);
  }
  return b.toCanvas();
}

// ---------------------------------------------------------------------------------------------
// Tile entry point

/**
 * Returns the cached 16x16 sprite for a tile, or null for EMPTY / unknown ids.
 * mask: see computeMask. variant: stable per-cell hash 0..255.
 */
export function getTileSprite(theme: ThemeId, tileId: number, mask: number, variant: number): HTMLCanvasElement | null {
  if (!TP[theme]) theme = 'meadow';
  const v = variant & 255;
  const m = mask & 15;
  switch (tileId) {
    case T.EMPTY:
      return null;
    case T.GROUND:
      return cached(`g|${theme}|${m}|${v & 7}`, () => groundTile(theme, m, v & 7));
    case T.BLOCK:
      return cached(`b|${theme}|${m}|${v & 3}`, () => blockTile(theme, m, v & 3));
    case T.PLATFORM:
      return cached(`p|${theme}|${m & 10}|${v & 3}`, () => platformTile(theme, m & 10, v & 3));
    case T.SPIKE_UP:
    case T.SPIKE_DOWN:
    case T.SPIKE_LEFT:
    case T.SPIKE_RIGHT:
      return cached(`s|${tileId}`, () => spikeTile(tileId));
    case T.JUMP_PAD:
      return getPadSprite(theme, 0);
    case T.CHECKPOINT:
      return getCheckpointSprite(theme, false, 0);
    case T.START:
      return startSprite();
    case T.FINISH:
      return getFinishSprite(0);
    case T.CRUMBLE: case T.CRACKED: case T.SWITCH: case T.SW_RED: case T.SW_BLUE: case T.BEAT_A: case T.BEAT_B:
    case T.BOOST_R: case T.BOOST_L: case T.CONVEYOR_R: case T.CONVEYOR_L: case T.DASH_ORB: case T.PORTAL_A: case T.PORTAL_B:
      return getGimmickSprite(theme, tileId, defaultGimmickLook(tileId));
    default: {
      const key = `d|${theme}|${tileId}`;
      const hit = cache.get(key);
      if (hit) return hit;
      const c = decoTile(theme, tileId);
      if (c) cache.set(key, c);
      return c;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Atlas fast path. Hundreds of tiny canvases can thrash the GPU texture cache when blitted every
// frame; drawTile() copies each sprite once into large shared atlas pages and blits from those.

const ATLAS_SIZE = 1024;
interface Slot {
  page: HTMLCanvasElement;
  x: number;
  y: number;
}
const atlasPages: HTMLCanvasElement[] = [];
let atlasCursor = ATLAS_SIZE * ATLAS_SIZE; // forces a new page on first use
const slots = new WeakMap<HTMLCanvasElement, Slot>();

function slotFor(c: HTMLCanvasElement): Slot {
  let s = slots.get(c);
  if (s) return s;
  const cells = ATLAS_SIZE / 16;
  if (atlasCursor >= cells * cells) {
    atlasPages.push(makeCanvas(ATLAS_SIZE, ATLAS_SIZE));
    atlasCursor = 0;
  }
  const page = atlasPages[atlasPages.length - 1];
  const x = (atlasCursor % cells) * 16;
  const y = Math.floor(atlasCursor / cells) * 16;
  atlasCursor++;
  page.getContext('2d')!.drawImage(c, x, y);
  s = { page, x, y };
  slots.set(c, s);
  return s;
}

/**
 * Same result as drawing getTileSprite(...) at (x, y) (tile top-left, integer px), but blits from a
 * shared atlas page. Animated tiles (pad/checkpoint/finish) use their static frame here.
 */
export function drawTile(ctx: CanvasRenderingContext2D, theme: ThemeId, tileId: number, mask: number, variant: number, x: number, y: number): void {
  const c = getTileSprite(theme, tileId, mask, variant);
  if (!c) return;
  drawSprite16(ctx, c, x, y);
}

/** Blit any 16x16 sprite from this module (e.g. animated frames) via the atlas. */
export function drawSprite16(ctx: CanvasRenderingContext2D, c: HTMLCanvasElement, x: number, y: number): void {
  if (c.width !== 16 || c.height !== 16) {
    ctx.drawImage(c, x, y);
    return;
  }
  const s = slotFor(c);
  ctx.drawImage(s.page, s.x, s.y, 16, 16, x, y, 16, 16);
}

// ---------------------------------------------------------------------------------------------
// MOVING PLATFORM (width wTiles*16, 8 px tall: 6 px slab = collision, 2 px underside machinery)

export function drawMover(ctx: CanvasRenderingContext2D, theme: ThemeId, x: number, y: number, wTiles: number): void {
  const w = Math.max(1, Math.min(16, Math.floor(wTiles) || 1));
  const c = cached(`mv|${theme}|${w}`, () => {
    const P = TP[theme] ?? TP.meadow;
    const W = w * 16;
    const b = new PB(W, 8);
    const [p0, p1, p2, p3] = theme === 'meadow' || theme === 'night' ? P.k : P.p;
    const acc = hx('#55ddf5');
    const accL = hx('#d6f8ff');
    for (let i = 0; i < W; i++) {
      b.set(i, 0, P.out);
      b.set(i, 1, p3);
      b.set(i, 2, p2);
      b.set(i, 3, p2);
      b.set(i, 4, p1);
      b.set(i, 5, P.out);
    }
    // panel seams every 16px with bolts
    for (let s = 0; s < w; s++) {
      const sx = s * 16;
      if (s > 0) {
        b.set(sx, 2, p0);
        b.set(sx, 3, p0);
        b.set(sx, 4, p0);
        b.set(sx + 1, 2, p3);
      }
      b.set(sx + 4, 3, p0);
      b.set(sx + 11, 3, p0);
      b.set(sx + 4, 2, p3);
      b.set(sx + 11, 2, p3);
    }
    // ends
    b.set(0, 0, 0);
    b.set(W - 1, 0, 0);
    b.set(0, 5, 0);
    b.set(W - 1, 5, 0);
    for (let yy = 1; yy <= 4; yy++) {
      b.set(0, yy, P.out);
      b.set(W - 1, yy, P.out);
    }
    for (let yy = 1; yy <= 4; yy++) {
      b.set(1, yy, acc);
      b.set(W - 2, yy, acc);
    }
    b.set(1, 1, accL);
    b.set(W - 2, 1, accL);
    // underside machinery: rails + central hub with light
    const hubW = Math.min(W - 6, 10);
    const hx0 = Math.floor((W - hubW) / 2);
    for (let i = 0; i < hubW; i++) {
      b.set(hx0 + i, 6, i === 0 || i === hubW - 1 ? P.out : p1);
    }
    for (let i = 1; i < hubW - 1; i++) b.set(hx0 + i, 7, P.out);
    b.set(hx0 + (hubW >> 1) - 1, 6, acc);
    b.set(hx0 + (hubW >> 1), 6, accL);
    if (W >= 32) {
      for (const ex of [3, W - 5]) {
        b.set(ex, 6, P.out);
        b.set(ex + 1, 6, P.out);
        b.set(ex, 7, P.out);
        b.set(ex + 1, 7, p1);
      }
    }
    return b.toCanvas();
  });
  ctx.drawImage(c, Math.round(x), Math.round(y));
}

// ---------------------------------------------------------------------------------------------
// BACKGROUNDS

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

const SKY: Record<ThemeId, string[]> = {
  meadow: ['#4aa8e4', '#6cc0ee', '#93d4f4', '#bfe6f8', '#dcf2fa'],
  cave: ['#07080f', '#0c0e1c', '#11142a', '#151a34', '#11142a'],
  volcano: ['#170818', '#2a0c28', '#46122e', '#6c1c30', '#9c3430'],
  ice: ['#86bce6', '#a4d0f0', '#c2e0f6', '#dcedf9', '#eef7fc'],
  factory: ['#142236', '#223648', '#3e4552', '#7a5650', '#c47444', '#e89a56'],
  night: ['#05071a', '#0a0f28', '#0f1838', '#172250', '#202c5c'],
};

function getSky(theme: ThemeId, w: number, h: number): HTMLCanvasElement {
  return cached(`sky|${theme}|${w}|${h}`, () => {
    const stops = SKY[theme].map((s) => hx(s));
    const b = new PB(w, h);
    const n = stops.length - 1;
    for (let y = 0; y < h; y++) {
      const t = (y / Math.max(1, h - 1)) * n;
      const i = Math.min(n - 1, Math.floor(t));
      const f = t - i;
      // dither only in a narrow band around each transition -> clean bands
      const ff = Math.max(0, Math.min(1, (f - 0.5) * 6 + 0.5));
      for (let x = 0; x < w; x++) {
        const th = (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
        b.d[y * w + x] = ff > th ? stops[i + 1] : stops[i];
      }
    }
    return b.toCanvas();
  });
}

type PostFn = (ctx: CanvasRenderingContext2D, x0: number, y: number, viewW: number, viewH: number, t: number) => void;

interface Layer {
  c: HTMLCanvasElement;
  w: number;
  h: number;
  fx: number;
  fy: number;
  anchor: 'top' | 'bottom';
  y0: number;
  drift: number;
  fill: string | null;
  glow?: HTMLCanvasElement;
  glowSpeed?: number;
  post?: PostFn;
}

interface BgDef {
  layers: Layer[];
  ambient: (ctx: CanvasRenderingContext2D, camX: number, camY: number, vw: number, vh: number, t: number) => void;
}

/** periodic 1-D noise with period L (integer frequencies => seamless) */
function pnoise(L: number, r: Rng, terms: [number, number][]): Float32Array {
  const out = new Float32Array(L);
  const ph = terms.map(() => r() * Math.PI * 2);
  for (let x = 0; x < L; x++) {
    let s = 0;
    for (let i = 0; i < terms.length; i++) s += terms[i][1] * Math.sin((x / L) * Math.PI * 2 * terms[i][0] + ph[i]);
    out[x] = s;
  }
  return out;
}

/** ridged periodic noise: sharp peaks */
function pridge(L: number, r: Rng, terms: [number, number][]): Float32Array {
  const out = new Float32Array(L);
  const ph = terms.map(() => r() * Math.PI * 2);
  for (let x = 0; x < L; x++) {
    let s = 0;
    for (let i = 0; i < terms.length; i++) s += terms[i][1] * (1 - Math.abs(Math.sin((x / L) * Math.PI * terms[i][0] + ph[i])));
    out[x] = s;
  }
  return out;
}

/** Fill a silhouette below heights[x]; two-tone (lit/shade) by slope with slanted terminator. */
function mountains(b: PB, top: Float32Array, lit: number, shade: number, body: number, toneDepth: number, edge = 0, snow?: { y: number; lit: number; shade: number; noise: Float32Array }): void {
  const L = b.w;
  const H = b.h;
  const hs = new Int32Array(L);
  for (let x = 0; x < L; x++) hs[x] = Math.round(top[x]);
  // smoothed profile for the light/shade terminator (avoids streaky noise)
  const sm = new Float32Array(L);
  for (let x = 0; x < L; x++) {
    let a = 0;
    for (let k = -6; k <= 6; k++) a += top[mod(x + k, L)];
    sm[x] = a / 13;
  }
  for (let x = 0; x < L; x++) {
    for (let y = Math.max(0, hs[x]); y < H; y++) {
      const dd = y - hs[x];
      let c = body;
      if (dd < toneDepth) {
        const sx = mod(x - Math.round(dd * 0.7), L);
        const slope = sm[mod(sx + 3, L)] - sm[mod(sx - 3, L)];
        c = slope <= 0 ? lit : shade;
        if (snow && y < snow.y + snow.noise[x]) c = slope <= 0 ? snow.lit : snow.shade;
      }
      if (edge && dd === 0 && hs[mod(x + 1, L)] >= hs[x] - 0 && c === lit) c = edge;
      b.set(x, y, c);
    }
  }
}

function hills(b: PB, top: Float32Array, body: number, rim: number): void {
  const L = b.w;
  for (let x = 0; x < L; x++) {
    const h = Math.round(top[x]);
    for (let y = Math.max(0, h); y < b.h; y++) b.set(x, y, body);
    const prev = Math.round(top[mod(x - 1, L)]);
    if (h <= prev) b.set(x, h, rim);
    if (h < prev - 1) for (let y = h; y < prev; y++) b.set(x, y, rim);
  }
}

function disc(m: Uint8Array, w: number, h: number, cx: number, cy: number, r: number): void {
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
    if (y < 0 || y >= h) continue;
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r + r * 0.6) m[y * w + mod(x, w)] = 1;
    }
  }
}

/** Colour a blob mask: lit top/left rim, shade bottom rim, body. */
function shadeMask(b: PB, m: Uint8Array, body: number, lit: number, shade: number, litOnlyTop = false): void {
  const w = b.w;
  const h = b.h;
  const at = (x: number, y: number) => (y < 0 || y >= h ? 0 : m[y * w + mod(x, w)]);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!m[y * w + x]) continue;
      let c = body;
      if (!at(x, y + 1) || !at(x, y + 2)) c = shade;
      if (!at(x, y - 1) || (!litOnlyTop && !at(x - 1, y))) c = lit;
      b.set(x, y, c);
    }
}

function pine(b: PB, x: number, baseY: number, height: number, c: number, cLit: number, snow = 0): void {
  for (let k = 0; k < height; k++) {
    const y = baseY - height + k;
    const tier = k % 5;
    const hw = Math.floor(k * 0.3) - (tier === 0 && k > 3 ? 2 : tier === 1 && k > 3 ? 1 : 0);
    for (let i = -hw; i <= hw; i++) b.set(x + i, y, i < 0 && i >= -hw ? (i === -hw ? cLit : c) : c);
    if (snow && tier === 0 && k > 0) for (let i = -hw; i <= Math.max(-hw, -1); i++) b.set(x + i, y, snow);
    if (snow && k === 0) b.set(x, y, snow);
  }
  b.set(x, baseY, c);
}

function makeLayer(pb: PB, fx: number, fy: number, anchor: 'top' | 'bottom', y0: number, fill: string | null, extra?: Partial<Layer>): Layer {
  return { c: pb.toCanvas(), w: pb.w, h: pb.h, fx, fy, anchor, y0, drift: 0, fill, ...extra };
}

// ---- particle helper (stable arrays)
interface Pt {
  x: number;
  y: number;
  s: number;
  v: number;
  p: number;
}
function pts(seed: number, n: number): Pt[] {
  const r = rng(seed);
  const a: Pt[] = [];
  for (let i = 0; i < n; i++) a.push({ x: r(), y: r(), s: r(), v: r(), p: r() * Math.PI * 2 });
  return a;
}

const CAM_REF = 100;

// ---- meadow
function buildMeadow(): BgDef {
  const r = rng(1001);
  // clouds
  const CW = 640;
  const cl = new PB(CW, 96, true);
  const cm = new Uint8Array(CW * 96);
  for (let i = 0; i < 7; i++) {
    const cx = i * 92 + ri(r, 0, 40);
    const base = ri(r, 30, 80);
    const wid = ri(r, 28, 64);
    const n = ri(r, 3, 5);
    for (let k = 0; k < n; k++) {
      const px = cx - wid / 2 + (wid * (k + 0.5)) / n + ri(r, -4, 4);
      const rad = ri(r, 6, 13) * (k === 0 || k === n - 1 ? 0.7 : 1);
      disc(cm, CW, 96, px, base - rad * 0.55, rad);
    }
    for (let y = base + 1; y < 96; y++) for (let x = cx - wid; x <= cx + wid; x++) cm[y * CW + mod(x, CW)] = 0;
  }
  shadeMask(cl, cm, hx('#e9f6fc'), hx('#ffffff'), hx('#c4e3f4'), true);
  // far hills
  const FW = 640;
  const far = new PB(FW, 130, true);
  mountains(far, (() => {
    const n = pnoise(FW, r, [[2, 16], [3, 9], [7, 4], [13, 1.5]]);
    for (let x = 0; x < FW; x++) n[x] += 52;
    return n;
  })(), hx('#b2dcd6'), hx('#9fd0ce'), hx('#9fd0ce'), 7);
  // mid hills with tiny trees
  const MW = 512;
  const mid = new PB(MW, 104, true);
  const mt = pnoise(MW, r, [[2, 10], [5, 6], [9, 3]]);
  for (let x = 0; x < MW; x++) mt[x] += 46;
  hills(mid, mt, hx('#7fc39c'), hx('#98d2a6'));
  for (let i = 0; i < 26; i++) {
    const x = ri(r, 0, MW - 1);
    const y = Math.round(mt[x]);
    const m2 = new Uint8Array(MW * 104);
    disc(m2, MW, 104, x, y - 3, ri(r, 2, 4));
    shadeMask(mid, m2, hx('#6fb492'), hx('#86c69c'), hx('#64a88a'));
  }
  // tree line
  const TW = 512;
  const tr = new PB(TW, 76, true);
  const tm = new Uint8Array(TW * 76);
  const ground = pnoise(TW, r, [[3, 3], [7, 2]]);
  for (let x = 0; x < TW; x++) for (let y = Math.round(44 + ground[x]); y < 76; y++) tm[y * TW + x] = 1;
  for (let x = 0; x < TW; x += ri(r, 7, 13)) {
    const rad = ri(r, 6, 11);
    const gy = 44 + ground[x];
    disc(tm, TW, 76, x, gy - rad * 0.8, rad);
    if (r() < 0.5) disc(tm, TW, 76, x + rad * 0.6, gy - rad * 0.4, rad * 0.7);
  }
  shadeMask(tr, tm, hx('#5c9e86'), hx('#6fb092'), hx('#4f8e7a'), true);
  // a few trunks peeking
  for (let i = 0; i < 18; i++) {
    const x = ri(r, 0, TW - 1);
    const gy = Math.round(44 + ground[x]);
    tr.set(x, gy - 1, hx('#3f6e5e'));
    tr.set(x, gy, hx('#3f6e5e'));
  }
  const birds = pts(1002, 4);
  return {
    layers: [
      makeLayer(cl, 0.04, 0.02, 'top', 4, null, { drift: 3 }),
      makeLayer(far, 0.08, 0.04, 'bottom', -30, '#9fd0ce'),
      makeLayer(mid, 0.18, 0.08, 'bottom', -22, '#7fc39c'),
      makeLayer(tr, 0.36, 0.14, 'bottom', -14, '#5c9e86'),
    ],
    ambient: (ctx, camX, _camY, vw, vh, t) => {
      ctx.fillStyle = '#3a6a7a';
      for (const b of birds) {
        const span = vw + 60;
        const x = Math.floor(mod(b.x * span + t * (8 + b.v * 6) - camX * 0.06, span)) - 30;
        const y = Math.floor(vh * (0.12 + b.y * 0.25) + Math.sin(t * 0.8 + b.p) * 3);
        const up = Math.floor(t * 4 + b.p * 3) % 2 === 0;
        ctx.fillRect(x, y, 1, 1);
        ctx.fillRect(x - 1, y - (up ? 1 : 0), 1, 1);
        ctx.fillRect(x + 1, y - (up ? 1 : 0), 1, 1);
        ctx.fillRect(x - 2, y - (up ? 2 : 0), 1, 1);
        ctx.fillRect(x + 2, y - (up ? 2 : 0), 1, 1);
      }
    },
  };
}

// ---- cave
function stalactites(b: PB, r: Rng, top: boolean, base: Float32Array, body: number, rim: number, count: number, minLen: number, maxLen: number, glowPb?: PB, cryCols?: number[]): void {
  const L = b.w;
  const H = b.h;
  for (let x = 0; x < L; x++) {
    const d = Math.round(base[x]);
    if (top) for (let y = 0; y < d; y++) b.set(x, y, body);
    else for (let y = H - d; y < H; y++) b.set(x, y, body);
  }
  for (let i = 0; i < count; i++) {
    const x = ri(r, 0, L - 1);
    const len = ri(r, minLen, maxLen);
    const wid = ri(r, 2, 5);
    const d = Math.round(base[x]);
    for (let k = 0; k < len; k++) {
      const hw = Math.max(0, Math.round(wid * (1 - k / len)));
      const y = top ? d + k : H - d - k - 1;
      for (let j = -hw; j <= hw; j++) b.set(x + j, y, j === -hw ? rim : body);
    }
  }
  if (glowPb && cryCols) {
    // crystal clusters along the floor / ceiling
    for (let i = 0; i < 9; i++) {
      const x = ri(r, 0, L - 1);
      const d = Math.round(base[x]);
      const n = ri(r, 2, 3);
      for (let k = 0; k < n; k++) {
        const cx = x + k * 3 - 3;
        const hgt = ri(r, 3, 7);
        for (let j = 0; j < hgt; j++) {
          const y = top ? d + j : H - d - j - 1;
          const wdt = j > hgt - 2 ? 0 : 1;
          for (let q = -wdt; q <= wdt; q++) b.set(cx + q, y, q < 0 ? cryCols[0] : cryCols[1]);
          glowPb.set(cx, y, cryCols[2]);
          glowPb.set(cx - 2, y, cryCols[3]);
          glowPb.set(cx + 2, y, cryCols[3]);
        }
      }
    }
  }
}

function buildCave(): BgDef {
  const r = rng(2001);
  const W1 = 640;
  const farTop = new PB(W1, 110, true);
  stalactites(farTop, r, true, (() => { const n = pnoise(W1, r, [[3, 8], [7, 5], [15, 2]]); for (let x = 0; x < W1; x++) n[x] += 20; return n; })(), hx('#161a30'), hx('#1e2340'), 40, 14, 60);
  const farBot = new PB(W1, 150, true);
  const g1 = new PB(W1, 150, true);
  stalactites(farBot, r, false, (() => { const n = pnoise(W1, r, [[2, 12], [5, 6], [11, 3]]); for (let x = 0; x < W1; x++) n[x] += 72; return n; })(), hx('#161a30'), hx('#1e2340'), 22, 8, 34, g1, [hx('#3c6aa0'), hx('#2c4e80'), hx('#55ddf5', 150), hx('#55ddf5', 50)]);
  const W2 = 512;
  const nearTop = new PB(W2, 80, true);
  stalactites(nearTop, r, true, (() => { const n = pnoise(W2, r, [[2, 6], [5, 4], [9, 2]]); for (let x = 0; x < W2; x++) n[x] += 10; return n; })(), hx('#0e1124'), hx('#1a1f38'), 26, 16, 56);
  const nearBot = new PB(W2, 110, true);
  const g2 = new PB(W2, 110, true);
  stalactites(nearBot, r, false, (() => { const n = pnoise(W2, r, [[3, 8], [7, 4]]); for (let x = 0; x < W2; x++) n[x] += 46; return n; })(), hx('#0e1124'), hx('#1a1f38'), 14, 6, 24, g2, [hx('#8a5ac8'), hx('#5e3c98'), hx('#c890ff', 150), hx('#c890ff', 45)]);
  const motes = pts(2002, 26);
  return {
    layers: [
      makeLayer(farTop, 0.1, 0.06, 'top', -8, '#161a30'),
      makeLayer(farBot, 0.1, 0.06, 'bottom', 0, '#161a30', { glow: g1.toCanvas(), glowSpeed: 1.3 }),
      makeLayer(nearTop, 0.26, 0.14, 'top', -4, '#0e1124'),
      makeLayer(nearBot, 0.26, 0.14, 'bottom', 4, '#0e1124', { glow: g2.toCanvas(), glowSpeed: 0.9 }),
    ],
    ambient: (ctx, camX, camY, vw, vh, t) => {
      for (const m of motes) {
        const span = vw + 20;
        const x = Math.floor(mod(m.x * span + Math.sin(t * 0.3 + m.p) * 10 - camX * (0.15 + m.s * 0.2), span)) - 10;
        const y = Math.floor(mod(m.y * vh - t * (2 + m.v * 3) - camY * 0.1, vh));
        const tw = Math.sin(t * (1 + m.v) + m.p);
        if (tw < -0.3) continue;
        ctx.fillStyle = tw > 0.6 ? '#7fd8ff' : '#3a5a86';
        ctx.fillRect(x, y, 1, 1);
      }
    },
  };
}

// ---- volcano
function buildVolcano(): BgDef {
  const r = rng(3001);
  const W1 = 640;
  const far = new PB(W1, 160, true);
  const ft = pridge(W1, r, [[2, 46], [5, 14], [11, 4]]);
  for (let x = 0; x < W1; x++) ft[x] = 150 - ft[x] - 30;
  // flatten a crater on the highest peak
  let pk = 0;
  for (let x = 0; x < W1; x++) if (ft[x] < ft[pk]) pk = x;
  for (let x = pk - 6; x <= pk + 6; x++) ft[mod(x, W1)] = ft[pk] + 2 + (Math.abs(x - pk) < 3 ? 1 : 0);
  mountains(far, ft, hx('#6a2442'), hx('#521b38'), hx('#521b38'), 400);
  const fg = new PB(W1, 160, true);
  for (let k = 0; k < 9; k++) {
    const y = Math.round(ft[pk]) + k;
    for (let x = pk - 4 + Math.floor(k / 3); x <= pk + 4 - Math.floor(k / 3); x++) {
      if (k === 0) fg.set(x, y, hx('#ffb347', 200));
      else if (k < 4) fg.set(x + ((k * 7) % 3) - 1, y, hx('#ff6a2e', 140));
    }
  }
  // lava trickle down the flank
  let lx = pk + 2;
  for (let y = Math.round(ft[pk]) + 2; y < 150; y++) {
    if (y % 3 === 0) lx += r() < 0.6 ? 1 : 0;
    fg.set(lx, y, hx('#ff6a2e', 120));
  }
  // smoke band
  const SW = 640;
  const smoke = new PB(SW, 90, true);
  const sm = new Uint8Array(SW * 90);
  for (let i = 0; i < 7; i++) {
    const cx = i * 92 + ri(r, 0, 50);
    const cy = ri(r, 26, 60);
    const n = ri(r, 4, 7);
    for (let k = 0; k < n; k++) {
      const rad = ri(r, 5, 11);
      disc(sm, SW, 90, cx + k * ri(r, 7, 12), cy + ri(r, -3, 3) - rad * 0.3, rad);
    }
    for (let y = cy + 3; y < 90; y++) for (let x = cx - 20; x < cx + 110; x++) sm[y * SW + mod(x, SW)] = 0;
  }
  shadeMask(smoke, sm, hx('#300d28'), hx('#3a112f'), hx('#280a22'), true);
  // mid mountains with glowing lava rivers
  const W2 = 512;
  const mid = new PB(W2, 120, true);
  const mt = pridge(W2, r, [[3, 28], [7, 10], [13, 3]]);
  for (let x = 0; x < W2; x++) mt[x] = 120 - mt[x] - 26;
  mountains(mid, mt, hx('#36122c'), hx('#2a0d24'), hx('#2a0d24'), 300);
  const mg = new PB(W2, 120, true);
  for (let i = 0; i < 5; i++) {
    let x = ri(r, 0, W2 - 1);
    for (let y = Math.round(mt[mod(x, W2)]) + 3; y < 120; y++) {
      if (r() < 0.3) x += r() < 0.5 ? -1 : 1;
      mg.set(x, y, hx('#ff5a24', 150));
      if (r() < 0.3) mg.set(x + 1, y, hx('#ffb347', 90));
    }
  }
  // near jagged rocks
  const W3 = 512;
  const near = new PB(W3, 74, true);
  const nt = pridge(W3, r, [[5, 16], [11, 8], [23, 3]]);
  for (let x = 0; x < W3; x++) nt[x] = 74 - nt[x] - 12;
  mountains(near, nt, hx('#22091c'), hx('#1a0716'), hx('#1a0716'), 300, hx('#4a1626'));
  const embers = pts(3002, 36);
  return {
    layers: [
      makeLayer(smoke, 0.03, 0.02, 'top', 6, null, { drift: 2 }),
      makeLayer(far, 0.07, 0.04, 'bottom', -24, '#521b38', { glow: fg.toCanvas(), glowSpeed: 1.6 }),
      makeLayer(mid, 0.18, 0.09, 'bottom', -16, '#2a0d24', { glow: mg.toCanvas(), glowSpeed: 1.1 }),
      makeLayer(near, 0.36, 0.15, 'bottom', -8, '#1a0716'),
    ],
    ambient: (ctx, camX, camY, vw, vh, t) => {
      for (const e of embers) {
        const span = vw + 20;
        const life = mod(t * (0.12 + e.v * 0.12) + e.y, 1);
        const x = Math.floor(mod(e.x * span + Math.sin(t * 1.3 + e.p) * 6 - camX * (0.2 + e.s * 0.3), span)) - 10;
        const y = Math.floor(vh + 10 - life * (vh + 20) - camY * 0.05);
        const flick = Math.sin(t * 9 + e.p * 5) > 0;
        ctx.fillStyle = life > 0.7 ? '#a8301e' : flick ? '#ffc84a' : '#ff7a2e';
        ctx.fillRect(x, y, 1, 1);
        if (e.s > 0.8 && life < 0.5) ctx.fillRect(x, y + 1, 1, 1);
      }
    },
  };
}

// ---- ice
function buildIce(): BgDef {
  const r = rng(4001);
  const W1 = 640;
  const far = new PB(W1, 170, true);
  const ft = pridge(W1, r, [[3, 44], [7, 16], [15, 5]]);
  for (let x = 0; x < W1; x++) ft[x] = 170 - ft[x] - 40;
  mountains(far, ft, hx('#c8def2'), hx('#adc7e6'), hx('#adc7e6'), 400, 0, { y: 92, lit: hx('#f2f8fe'), shade: hx('#d4e4f6'), noise: pnoise(W1, r, [[17, 3], [31, 2]]) });
  const W2 = 512;
  const mid = new PB(W2, 130, true);
  const mt = pridge(W2, r, [[4, 30], [9, 10], [19, 3]]);
  for (let x = 0; x < W2; x++) mt[x] = 130 - mt[x] - 30;
  mountains(mid, mt, hx('#a2c0e2'), hx('#88a8d4'), hx('#88a8d4'), 300, 0, { y: 66, lit: hx('#e8f2fc'), shade: hx('#c4d8f0'), noise: pnoise(W2, r, [[13, 3], [29, 2]]) });
  const W3 = 512;
  const near = new PB(W3, 84, true);
  const ng = pnoise(W3, r, [[3, 3], [8, 2]]);
  for (let x = 0; x < W3; x++) for (let y = Math.round(64 + ng[x]); y < 84; y++) near.set(x, y, hx('#7092c0'));
  for (let x = 0; x < W3; x += ri(r, 6, 12)) {
    const h = ri(r, 16, 34);
    pine(near, x, Math.round(64 + ng[x]), h, hx('#7092c0'), hx('#86a6d0'), hx('#e2eefa'));
  }
  for (let x = 0; x < W3; x++) {
    const y = Math.round(64 + ng[x]);
    near.set(x, y, hx('#e2eefa'));
  }
  const flakes = pts(4002, 80);
  return {
    layers: [
      makeLayer(far, 0.07, 0.04, 'bottom', -14, '#adc7e6'),
      makeLayer(mid, 0.17, 0.09, 'bottom', -16, '#88a8d4'),
      makeLayer(near, 0.34, 0.15, 'bottom', -10, '#7092c0'),
    ],
    ambient: (ctx, camX, camY, vw, vh, t) => {
      for (const f of flakes) {
        const near = f.s > 0.75;
        const par = near ? 0.6 : 0.25 + f.s * 0.2;
        const span = vw + 20;
        const fall = (near ? 22 : 12) + f.v * 8;
        const x = Math.floor(mod(f.x * span + Math.sin(t * 0.9 + f.p) * 5 + t * 6 - camX * par, span)) - 10;
        const y = Math.floor(mod(f.y * (vh + 10) + t * fall - camY * par * 0.5, vh + 10)) - 5;
        ctx.fillStyle = near ? '#ffffff' : '#f0f7ff';
        ctx.fillRect(x, y, near ? 2 : 1, near ? 2 : 1);
      }
    },
  };
}

// ---- factory
function buildFactory(): BgDef {
  const r = rng(5001);
  const W1 = 640;
  const far = new PB(W1, 150, true);
  const farC = hx('#5a4450');
  const farW = hx('#9c6a58');
  let x = 0;
  while (x < W1) {
    const bw = ri(r, 14, 40);
    const bh = ri(r, 30, 80);
    far.rect(x, 150 - bh, bw, bh, farC);
    for (let wy = 150 - bh + 4; wy < 146; wy += 5)
      for (let wx = x + 3; wx < x + bw - 3; wx += 4) if (r() < 0.22) far.set(wx, wy, farW);
    if (r() < 0.45) {
      const cx = x + ri(r, 2, Math.max(3, bw - 5));
      const ch = ri(r, 14, 34);
      far.rect(cx, 150 - bh - ch, 3, ch, farC);
    }
    x += bw + ri(r, 0, 6);
  }
  // mid: plants, tanks, chimneys
  const W2 = 512;
  const mid = new PB(W2, 130, true);
  const midC = hx('#3a2c3a');
  const midL = hx('#4a3a48');
  const chimneys: { x: number; y: number }[] = [];
  x = 0;
  while (x < W2) {
    const kind = r();
    if (kind < 0.45) {
      const bw = ri(r, 30, 60);
      const bh = ri(r, 36, 60);
      mid.rect(x, 130 - bh, bw, bh, midC);
      // saw-tooth roof
      for (let k = 0; k < bw; k++) {
        const tooth = k % 10;
        for (let y = 0; y < (tooth < 7 ? tooth : 0) >> 1; y++) mid.set(x + k, 130 - bh - y - 1, midC);
      }
      for (let k = 0; k < bw; k++) mid.set(x + k, 130 - bh, midL);
      x += bw + ri(r, 2, 8);
    } else if (kind < 0.75) {
      const cw = ri(r, 6, 8);
      const ch = ri(r, 80, 112);
      mid.rect(x, 130 - ch, cw, ch, midC);
      mid.rect(x - 1, 130 - ch, cw + 2, 3, midL);
      for (let y = 130 - ch + 10; y < 130; y += 12) mid.rect(x, y, cw, 1, midL);
      chimneys.push({ x: x + (cw >> 1), y: 130 - ch });
      x += cw + ri(r, 6, 16);
    } else {
      const tr = ri(r, 12, 18);
      const m = new Uint8Array(W2 * 130);
      disc(m, W2, 130, x + tr, 130 - tr - 8, tr);
      for (let y = 130 - tr - 8; y < 130; y++) for (let k = 0; k <= tr * 2; k++) m[y * W2 + mod(x + k, W2)] = 1;
      shadeMask(mid, m, midC, midL, midC, true);
      x += tr * 2 + ri(r, 4, 10);
    }
  }
  // near: steel truss
  const W3 = 384;
  const near = new PB(W3, 96, true);
  const g = hx('#201a26');
  const gl = hx('#342a3a');
  const top = 30;
  const bot = 54;
  for (let k = 0; k < W3; k++) {
    near.set(k, top, gl);
    near.set(k, top + 1, g);
    near.set(k, top + 2, g);
    near.set(k, bot, gl);
    near.set(k, bot + 1, g);
  }
  for (let px = 0; px < W3; px += 48) {
    near.rect(px, top, 4, 96 - top, g);
    near.rect(px, top, 1, 96 - top, gl);
    for (let k = 0; k <= 44; k++) {
      const yy = top + 2 + Math.round((k * (bot - top - 2)) / 44);
      near.set(px + 4 + k, yy, g);
      near.set(px + 4 + k, bot - Math.round((k * (bot - top - 2)) / 44), g);
    }
  }
  const blink = chimneys.slice();
  const puffs = pts(5002, 6);
  const smokePost: PostFn = (ctx, x0, y, vw, _vh, t) => {
    for (let copy = x0; copy < vw; copy += W2) {
      for (let i = 0; i < chimneys.length; i++) {
        const ch = chimneys[i];
        const sx = copy + ch.x;
        if (sx < -60 || sx > vw + 60) continue;
        for (const p of puffs) {
          const life = mod(t * 0.18 + p.y + i * 0.37, 1);
          const px = Math.floor(sx + life * 26 + Math.sin(life * 6 + p.p) * 2);
          const py = Math.floor(y + ch.y - 2 - life * 56);
          const rad = 1 + Math.floor(life * 5);
          ctx.fillStyle = life < 0.5 ? '#5e5058' : '#4e4450';
          ctx.fillRect(px - rad, py - rad + 1, rad * 2 + 1, rad * 2 - 1);
          ctx.fillRect(px - rad + 1, py - rad, rad * 2 - 1, rad * 2 + 1);
        }
        if (Math.floor(t * 1.2 + i * 0.7) % 2 === 0) {
          ctx.fillStyle = '#ff6475';
          ctx.fillRect(sx, y + blink[i].y - 2, 1, 1);
        }
      }
    }
  };
  return {
    layers: [
      makeLayer(far, 0.07, 0.04, 'bottom', -18, '#5a4450'),
      makeLayer(mid, 0.18, 0.09, 'bottom', -18, '#3a2c3a', { post: smokePost }),
      makeLayer(near, 0.42, 0.16, 'bottom', 0, '#201a26'),
    ],
    ambient: () => {},
  };
}

// ---- night
function buildNight(): BgDef {
  const r = rng(6001);
  const SW = 640;
  const SH = 300;
  const stars = new PB(SW, SH, true);
  const tw: { x: number; y: number; p: number; s: number }[] = [];
  for (let i = 0; i < 220; i++) {
    const x = ri(r, 0, SW - 1);
    const y = ri(r, 0, SH - 1);
    const fade = y / SH;
    const c = r() < 0.5 ? '#3a4a80' : r() < 0.6 ? '#6a7ab4' : '#a8b4e0';
    if (fade > 0.85 && r() < 0.6) continue;
    stars.set(x, y, hx(c));
    if (r() < 0.14 && fade < 0.7) tw.push({ x, y, p: r() * 6.28, s: 0.6 + r() * 1.6 });
  }
  // moon
  const mx = 430;
  const my = 46;
  const mr = 13;
  for (let y = -mr - 3; y <= mr + 3; y++)
    for (let x = -mr - 3; x <= mr + 3; x++) {
      const d = Math.sqrt(x * x + y * y);
      if (d <= mr) {
        const shade = x * 0.6 + y * 0.5 > mr * 0.45;
        stars.set(mx + x, my + y, hx(shade ? '#cfc8a8' : '#f2eed6'));
      } else if (d <= mr + 1.5) stars.set(mx + x, my + y, hx('#f2eed6', 40));
      else if (d <= mr + 3) stars.set(mx + x, my + y, hx('#f2eed6', 18));
    }
  for (const [cx, cy, cr] of [[-4, -3, 2], [3, 4, 3], [5, -5, 1.5], [-5, 6, 1.5]] as const)
    for (let y = -3; y <= 3; y++)
      for (let x = -3; x <= 3; x++) if (x * x + y * y <= cr * cr) stars.set(mx + cx + x, my + cy + y, hx('#d8d2b4'));
  const W1 = 640;
  const far = new PB(W1, 120, true);
  const ft = pnoise(W1, r, [[2, 12], [5, 8], [11, 3]]);
  for (let x = 0; x < W1; x++) ft[x] += 52;
  hills(far, ft, hx('#121a3c'), hx('#1a2450'));
  const W2 = 512;
  const city = new PB(W2, 110, true);
  const cc = hx('#0d1230');
  const ccl = hx('#151c42');
  let x = 0;
  while (x < W2) {
    const bw = ri(r, 10, 26);
    const bh = ri(r, 24, 70);
    city.rect(x, 110 - bh, bw, bh, cc);
    for (let k = 0; k < bw; k++) city.set(x + k, 110 - bh, ccl);
    if (r() < 0.25) city.rect(x + (bw >> 1), 110 - bh - 6, 1, 6, cc);
    for (let wy = 110 - bh + 4; wy < 106; wy += 4)
      for (let wx = x + 2; wx < x + bw - 2; wx += 3) if (r() < 0.12) city.set(wx, wy, hx(r() < 0.3 ? '#ffd65c' : '#8a7040'));
    x += bw + ri(r, 1, 5);
  }
  const W3 = 512;
  const forest = new PB(W3, 72, true);
  const fg = pnoise(W3, r, [[3, 3], [8, 2]]);
  for (let k = 0; k < W3; k++) for (let y = Math.round(58 + fg[k]); y < 72; y++) forest.set(k, y, hx('#080b1e'));
  for (let k = 0; k < W3; k += ri(r, 5, 10)) pine(forest, k, Math.round(58 + fg[k]), ri(r, 14, 30), hx('#080b1e'), hx('#10163a'));
  const twinkle: PostFn = (ctx, x0, y, vw, _vh, t) => {
    for (let copy = x0; copy < vw; copy += SW) {
      for (const s of tw) {
        const sx = copy + s.x;
        if (sx < -2 || sx > vw + 2) continue;
        const v = Math.sin(t * s.s + s.p);
        if (v < 0.2) continue;
        ctx.fillStyle = v > 0.85 ? '#ffffff' : '#d4dcff';
        ctx.fillRect(sx, y + s.y, 1, 1);
        if (v > 0.93) {
          ctx.fillStyle = '#8a9ad0';
          ctx.fillRect(sx - 1, y + s.y, 1, 1);
          ctx.fillRect(sx + 1, y + s.y, 1, 1);
          ctx.fillRect(sx, y + s.y - 1, 1, 1);
          ctx.fillRect(sx, y + s.y + 1, 1, 1);
        }
      }
    }
    // shooting star every ~11 s
    const cyc = mod(t, 11);
    if (cyc < 0.6) {
      const k = Math.floor(t / 11);
      const rr = rng(k * 97 + 5);
      const sx0 = Math.floor(rr() * vw);
      const sy0 = Math.floor(10 + rr() * 50);
      const p = cyc / 0.6;
      for (let i = 0; i < 8; i++) {
        const q = p * 60 - i * 2;
        if (q < 0) continue;
        ctx.fillStyle = i === 0 ? '#ffffff' : i < 4 ? '#c8d4ff' : '#5a6aa8';
        ctx.fillRect(sx0 + Math.floor(q), sy0 + Math.floor(q * 0.45), 1, 1);
      }
    }
  };
  const flies = pts(6002, 14);
  return {
    layers: [
      makeLayer(stars, 0.02, 0.01, 'top', 0, null, { post: twinkle }),
      makeLayer(far, 0.08, 0.04, 'bottom', -40, '#121a3c'),
      makeLayer(city, 0.2, 0.09, 'bottom', -30, '#0d1230'),
      makeLayer(forest, 0.38, 0.15, 'bottom', -8, '#080b1e'),
    ],
    ambient: (ctx, camX, camY, vw, vh, t) => {
      for (const f of flies) {
        const span = vw + 20;
        const x = Math.floor(mod(f.x * span + Math.sin(t * 0.5 + f.p) * 14 - camX * 0.45, span)) - 10;
        const y = Math.floor(vh * (0.62 + f.y * 0.3) + Math.sin(t * 0.8 + f.p * 2) * 6 - camY * 0.02);
        const b = Math.sin(t * 2.2 + f.p * 3);
        if (b < 0) continue;
        ctx.fillStyle = b > 0.7 ? '#e8ff9a' : '#7a9a50';
        ctx.fillRect(x, y, 1, 1);
      }
    },
  };
}

const BG_BUILDERS: Record<ThemeId, () => BgDef> = {
  meadow: buildMeadow,
  cave: buildCave,
  volcano: buildVolcano,
  ice: buildIce,
  factory: buildFactory,
  night: buildNight,
};
const bgCache = new Map<ThemeId, BgDef>();

function getBg(theme: ThemeId): BgDef {
  let d = bgCache.get(theme);
  if (!d) {
    d = (BG_BUILDERS[theme] ?? buildMeadow)();
    bgCache.set(theme, d);
  }
  return d;
}

function drawLayer(ctx: CanvasRenderingContext2D, L: Layer, camX: number, camY: number, vw: number, vh: number, t: number): void {
  const ox = Math.floor(camX * L.fx + t * L.drift);
  const x0 = -mod(ox, L.w);
  const maxUp = Math.round(L.h * 0.35);
  const shift = Math.max(-maxUp, Math.min(24, Math.round(-(camY - CAM_REF) * L.fy)));
  const y = L.anchor === 'bottom' ? vh - L.h + L.y0 + shift : L.y0 + shift;
  for (let x = x0; x < vw; x += L.w) ctx.drawImage(L.c, x, y);
  if (L.fill) {
    ctx.fillStyle = L.fill;
    if (L.anchor === 'bottom' && y + L.h < vh) ctx.fillRect(0, y + L.h, vw, vh - (y + L.h));
    if (L.anchor === 'top' && y > 0) ctx.fillRect(0, 0, vw, y);
  }
  if (L.glow) {
    const a = 0.55 + 0.45 * Math.sin(t * (L.glowSpeed ?? 1));
    ctx.globalAlpha = Math.round(a * 6) / 6; // stepped pulse
    if (ctx.globalAlpha > 0) for (let x = x0; x < vw; x += L.w) ctx.drawImage(L.glow, x, y);
    ctx.globalAlpha = 1;
  }
  if (L.post) L.post(ctx, x0, y, vw, vh, t);
}

/** Fills the whole view with the theme sky + parallax layers + ambient motion. */
export function drawBackground(ctx: CanvasRenderingContext2D, theme: ThemeId, camX: number, camY: number, viewW: number, viewH: number, timeSec: number): void {
  if (!SKY[theme]) theme = 'meadow';
  const vw = Math.max(1, Math.ceil(viewW));
  const vh = Math.max(1, Math.ceil(viewH));
  const t = Number.isFinite(timeSec) ? timeSec : 0;
  const cx = Math.round(camX) || 0;
  const cy = Math.round(camY) || 0;
  const prevSmooth = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(getSky(theme, vw, vh), 0, 0);
  const bg = getBg(theme);
  for (const L of bg.layers) drawLayer(ctx, L, cx, cy, vw, vh, t);
  bg.ambient(ctx, cx, cy, vw, vh, t);
  ctx.imageSmoothingEnabled = prevSmooth;
}

// ---------------------------------------------------------------------------------------------
// BLOCK RUSH GIMMICKS
// Terrain-like gimmicks (crumble, cracked, conveyor) use the theme ramps; "signal" gimmicks
// (switch, colour blocks, beat blocks, boost, orb, portals) use fixed high-contrast palettes so
// they read the same in every theme, like hazards do.

/** Visual state for a gimmick tile drawn this frame. */
export interface GimmickLook {
  /** Is the tile currently solid / present for the viewed player. */
  on: boolean;
  /** Blink warning (beat blocks about to switch, crumble shaking). */
  warn: boolean;
  /** Animation frame counter (~10 fps). */
  frame: number;
  /** ON/OFF switch state (0 red, 1 blue). */
  sw: number;
}

const GIM_OUT = hx('#120c16');

function bevelBlock(b: PB, ramp: number[], out: number): void {
  // ramp: [dark, mid, light, highlight]
  b.rect(0, 0, 16, 16, ramp[1]);
  for (let i = 0; i < 16; i++) {
    b.set(i, 0, out); b.set(i, 15, out); b.set(0, i, out); b.set(15, i, out);
  }
  for (let i = 1; i < 15; i++) { b.set(i, 1, ramp[3]); b.set(1, i, ramp[2]); b.set(i, 14, ramp[0]); b.set(14, i, ramp[0]); }
  b.set(1, 1, ramp[3]);
}

function dottedFrame(b: PB, c: number, inset = 1): void {
  const lo = inset, hi = 15 - inset;
  for (let i = lo; i <= hi; i++) {
    if (((i >> 1) & 1) === 0) { b.set(i, lo, c); b.set(i, hi, c); b.set(lo, i, c); b.set(hi, i, c); }
  }
}

function crumbleTile(theme: ThemeId, stage: number): HTMLCanvasElement {
  const P = TP[theme] ?? TP.meadow;
  const b = new PB(16, 16);
  const r = rng(seedOf(theme, 31, stage));
  // a slab of loose, chunky bricks
  b.rect(0, 0, 16, 16, P.f[2]);
  for (let i = 0; i < 16; i++) { b.set(i, 1, P.t[2]); b.set(i, 2, P.t[1]); }
  for (let y = 3; y < 15; y++) for (let x = 1; x < 15; x++) if (r() < 0.18) b.set(x, y, P.f[r() < 0.5 ? 1 : 3]);
  // mortar joints
  for (let x = 0; x < 16; x++) { b.set(x, 7, P.f[0]); b.set(x, 11, P.f[0]); }
  for (const [x, y0, y1] of [[5, 3, 7], [11, 3, 7], [3, 8, 11], [9, 8, 11], [13, 8, 11], [6, 12, 15], [12, 12, 15]] as const) {
    for (let y = y0; y < y1; y++) b.set(x, y, P.f[0]);
  }
  // cracks grow while shaking
  const crack = stage ? hx('#fff2b0') : P.f[0];
  const path = stage ? [[4, 3], [5, 4], [6, 5], [6, 6], [7, 8], [8, 9], [8, 10], [9, 12], [10, 13], [11, 3], [10, 5], [11, 6], [12, 9]] : [[4, 3], [5, 4], [6, 5], [11, 9], [12, 10]];
  for (const [x, y] of path) b.set(x, y, crack);
  for (let i = 0; i < 16; i++) { b.set(i, 0, P.out); b.set(i, 15, P.out); b.set(0, i, P.out); b.set(15, i, P.out); }
  // chipped corners
  b.set(0, 0, 0); b.set(15, 0, 0); b.set(0, 15, 0); b.set(15, 15, 0);
  return b.toCanvas();
}

function crackedTile(theme: ThemeId): HTMLCanvasElement {
  const P = TP[theme] ?? TP.meadow;
  const b = new PB(16, 16);
  bevelBlock(b, P.k, P.out);
  // big zig-zag fracture with a hot rim: "hit me with a dash"
  const hot = hx('#ffd65c');
  const dk = P.kSeam;
  const crack = [[7, 2], [8, 3], [7, 4], [6, 5], [7, 6], [8, 7], [9, 8], [8, 9], [7, 10], [8, 11], [9, 12], [8, 13], [3, 6], [4, 7], [5, 7], [12, 9], [11, 10], [10, 10]];
  for (const [x, y] of crack) { b.set(x, y, dk); b.set(x + 1, y, hot); }
  b.set(3, 11, P.k[0]); b.set(12, 4, P.k[0]); b.set(4, 3, P.k[3]);
  return b.toCanvas();
}

const SW_RED = [hx('#7a1a2a'), hx('#d8364a'), hx('#ff6475'), hx('#ffb3bb')];
const SW_BLUE = [hx('#1a3a8a'), hx('#2f6ee0'), hx('#55a8ff'), hx('#bfe0ff')];
const BEAT_A = [hx('#6a1e78'), hx('#b43ad0'), hx('#e070ff'), hx('#f6c8ff')];
const BEAT_B = [hx('#145e4a'), hx('#1fa678'), hx('#3fe0a0'), hx('#c0ffe4')];

function colourBlock(ramp: number[], on: boolean, glyph: 'gem' | 'note', alt: boolean): HTMLCanvasElement {
  const b = new PB(16, 16);
  if (!on) {
    dottedFrame(b, ramp[2], 1);
    if (glyph === 'note') { b.set(7, 6, ramp[1]); b.set(8, 9, ramp[1]); } else { b.set(7, 7, ramp[1]); b.set(8, 8, ramp[1]); }
    return b.toCanvas();
  }
  const r = alt ? [ramp[2], ramp[2], ramp[3], hx('#ffffff')] : ramp;
  bevelBlock(b, r, GIM_OUT);
  const ink = alt ? ramp[1] : ramp[3];
  if (glyph === 'gem') {
    for (const [x, y] of [[7, 4], [8, 4], [6, 5], [9, 5], [5, 6], [10, 6], [5, 7], [10, 7], [6, 8], [9, 8], [7, 9], [8, 9]]) b.set(x, y, ink);
    b.rect(7, 6, 2, 2, r[0]);
  } else {
    // eighth note
    for (let y = 4; y <= 9; y++) b.set(9, y, ink);
    b.set(10, 4, ink); b.set(11, 5, ink); b.set(11, 6, ink);
    b.rect(6, 9, 3, 2, ink); b.set(7, 11, ink);
  }
  return b.toCanvas();
}

function switchTile(sw: number, bonk: boolean): HTMLCanvasElement {
  const b = new PB(16, 16);
  const frame = [hx('#3a4054'), hx('#6c768e'), hx('#a8b2c8'), hx('#e4e8f0')];
  bevelBlock(b, frame, GIM_OUT);
  const ramp = sw ? SW_BLUE : SW_RED;
  // lit face
  b.rect(3, 3, 10, 10, ramp[bonk ? 2 : 1]);
  for (let i = 3; i < 13; i++) { b.set(i, 3, ramp[3]); b.set(3, i, ramp[2]); b.set(i, 12, ramp[0]); b.set(12, i, ramp[0]); }
  const w = hx('#ffffff');
  if (sw) {
    // "ON": a filled ring
    for (const [x, y] of [[7, 5], [8, 5], [6, 6], [9, 6], [5, 7], [10, 7], [5, 8], [10, 8], [6, 9], [9, 9], [7, 10], [8, 10]]) b.set(x, y, w);
    b.rect(7, 7, 2, 2, w);
  } else {
    // "OFF": an exclamation mark
    for (let y = 5; y <= 8; y++) { b.set(7, y, w); b.set(8, y, w); }
    b.set(7, 10, w); b.set(8, 10, w);
  }
  return b.toCanvas();
}

function boostTile(dir: number, frame: number): HTMLCanvasElement {
  const b = new PB(16, 16);
  const plate = [hx('#2a2230'), hx('#4a3e56')];
  const yel = hx('#ffd65c'), ora = hx('#ff9a3d'), wht = hx('#fff2b0');
  // low plate on the floor (5 px)
  b.rect(0, 11, 16, 5, plate[1]);
  for (let x = 0; x < 16; x++) { b.set(x, 11, hx('#7a6c8a')); b.set(x, 15, plate[0]); }
  // scrolling chevrons ('>' marks every 4 px)
  const off = mod(frame, 4);
  for (let k = -1; k < 5; k++) {
    const c0 = k * 4 + off;
    const pts: [number, number, number][] = [[c0, 12, ora], [c0, 14, ora], [c0 + 1, 13, yel], [c0 + 1, 12, yel], [c0 + 1, 14, yel], [c0 + 2, 13, wht]];
    for (const [px, py, c] of pts) {
      if (px < 0 || px > 15) continue;
      b.set(dir > 0 ? px : 15 - px, py, c);
    }
  }
  outline(b, GIM_OUT);
  return b.toCanvas();
}

function conveyorTile(theme: ThemeId, dir: number, frame: number): HTMLCanvasElement {
  const P = TP[theme] ?? TP.meadow;
  const b = new PB(16, 16);
  const body = theme === 'meadow' || theme === 'night' ? P.k : P.p;
  b.rect(0, 0, 16, 16, body[1]);
  // belt tread (top 4 px) with moving teeth
  const belt = hx('#2a2a34'), beltL = hx('#4a4a5a'), tooth = hx('#c8ccd8');
  b.rect(0, 0, 16, 4, belt);
  for (let x = 0; x < 16; x++) b.set(x, 1, beltL);
  const off = mod(dir > 0 ? frame : -frame, 4);
  for (let x = 0; x < 16; x++) if (mod(x - off, 4) === 0) { b.set(x, 1, tooth); b.set(x, 2, beltL); }
  // rollers
  for (const cx of [4, 11]) {
    b.rect(cx - 2, 6, 5, 5, body[0]);
    b.rect(cx - 1, 7, 3, 3, body[2]);
    const spoke = mod(frame + cx, 2) === 0;
    b.set(cx, spoke ? 7 : 8, body[3]);
    b.set(cx, spoke ? 9 : 8, body[0]);
  }
  // arrow plate
  const acc = hx('#ffd65c');
  const ax = dir > 0 ? [6, 7, 8, 9] : [9, 8, 7, 6];
  b.set(ax[0], 13, acc); b.set(ax[1], 13, acc); b.set(ax[2], 13, acc); b.set(ax[3], 13, acc);
  b.set(ax[2], 12, acc); b.set(ax[2], 14, acc);
  for (let i = 0; i < 16; i++) { b.set(i, 0, P.out); b.set(i, 15, P.out); b.set(0, i, P.out); b.set(15, i, P.out); }
  b.set(0, 3, belt); b.set(15, 3, belt);
  return b.toCanvas();
}

function orbSprite(frame: number, on: boolean): HTMLCanvasElement {
  const b = new PB(16, 16);
  if (!on) {
    for (const [x, y] of [[7, 4], [8, 4], [5, 7], [10, 7], [5, 9], [10, 9], [7, 12], [8, 12]]) b.set(x, y, hx('#3a6a8a'));
    return b.toCanvas();
  }
  const c0 = hx('#1a6a9a'), c1 = hx('#2fb8e8'), c2 = hx('#7fe8ff'), c3 = hx('#ffffff');
  // diamond gem 10 px tall
  const shape = [
    '.....01.....',
    '....0221....',
    '...023211...',
    '..02332111..',
    '..12221110..',
    '...111100...',
    '....1100....',
    '.....00.....',
  ];
  const pal: Record<string, number> = { '0': c0, '1': c1, '2': c2, '3': c3 };
  for (let y = 0; y < shape.length; y++) for (let x = 0; x < 12; x++) {
    const ch = shape[y][x];
    if (ch !== '.') b.set(2 + x, 4 + y, pal[ch]);
  }
  outline(b, GIM_OUT);
  // twinkle
  const f = mod(frame, 8);
  if (f < 3) { b.set(12, 3 + f, c3); b.set(13, 4 + f, c2); }
  return b.toCanvas();
}

function portalSprite(kind: number, frame: number): HTMLCanvasElement {
  const b = new PB(16, 16);
  const ramp = kind === 0
    ? [hx('#7a2e10'), hx('#e8702a'), hx('#ffb84a'), hx('#fff2b0')]
    : [hx('#3a1a6a'), hx('#8a4ae0'), hx('#c48aff'), hx('#f0dcff')];
  const core = kind === 0 ? hx('#2a0e08') : hx('#120a26');
  // vertical oval ring (12 x 16)
  const cx = 7.5, cy = 7.5;
  const f = mod(frame, 8);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const dx = (x - cx) / 6, dy = (y - cy) / 8;
    const d = dx * dx + dy * dy;
    if (d > 1.0) continue;
    if (d > 0.55) {
      // ring with a rotating bright arc (angle approximated by quadrant + octant, no trig)
      const oct = (x < cx ? 4 : 0) + (y < cy ? (x < cx ? 3 : 0) : (x < cx ? 0 : 2)) + (Math.abs(x - cx) > Math.abs(y - cy) * 0.75 ? 1 : 0);
      const lit = mod(oct - f, 8);
      b.set(x, y, lit === 0 ? ramp[3] : lit < 3 ? ramp[2] : ramp[1]);
    } else {
      b.set(x, y, core);
      // swirl specks
      if (mod(x * 3 + y * 5 + f * 2, 11) === 0) b.set(x, y, ramp[0]);
    }
  }
  outline(b, GIM_OUT);
  return b.toCanvas();
}

/** Sprite for a gimmick tile in its current visual state. */
export function getGimmickSprite(theme: ThemeId, id: number, look: GimmickLook): HTMLCanvasElement | null {
  if (!TP[theme]) theme = 'meadow';
  const f4 = mod(Math.floor(look.frame), 4);
  const f8 = mod(Math.floor(look.frame), 8);
  switch (id) {
    case T.CRUMBLE:
      return look.on ? cached(`gm|cr|${theme}|${look.warn ? 1 : 0}`, () => crumbleTile(theme, look.warn ? 1 : 0)) : null;
    case T.CRACKED:
      return look.on ? cached(`gm|ck|${theme}`, () => crackedTile(theme)) : null;
    case T.SWITCH:
      return cached(`gm|sw|${look.sw}|${look.warn ? 1 : 0}`, () => switchTile(look.sw, look.warn));
    case T.SW_RED:
      return cached(`gm|r|${look.on ? 1 : 0}`, () => colourBlock(SW_RED, look.on, 'gem', false));
    case T.SW_BLUE:
      return cached(`gm|b|${look.on ? 1 : 0}`, () => colourBlock(SW_BLUE, look.on, 'gem', false));
    case T.BEAT_A:
    case T.BEAT_B: {
      const alt = look.on && look.warn && f4 < 2;
      const ghostBlink = !look.on && look.warn && f4 < 2;
      const ramp = id === T.BEAT_A ? BEAT_A : BEAT_B;
      return cached(`gm|bt|${id}|${look.on ? 1 : 0}|${alt ? 1 : 0}|${ghostBlink ? 1 : 0}`, () => {
        if (ghostBlink) {
          const b = new PB(16, 16);
          dottedFrame(b, ramp[3], 1);
          dottedFrame(b, ramp[2], 3);
          return b.toCanvas();
        }
        return colourBlock(ramp, look.on, 'note', alt);
      });
    }
    case T.BOOST_R:
    case T.BOOST_L:
      return cached(`gm|bo|${id}|${f4}`, () => boostTile(id === T.BOOST_R ? 1 : -1, f4));
    case T.CONVEYOR_R:
    case T.CONVEYOR_L:
      return cached(`gm|cv|${theme}|${id}|${f4}`, () => conveyorTile(theme, id === T.CONVEYOR_R ? 1 : -1, f4));
    case T.DASH_ORB:
      return cached(`gm|orb|${look.on ? f8 : -1}`, () => orbSprite(f8, look.on));
    case T.PORTAL_A:
    case T.PORTAL_B:
      return cached(`gm|pt|${id}|${f8}`, () => portalSprite(id === T.PORTAL_A ? 0 : 1, f8));
  }
  return null;
}

/** Default (editor / thumbnail) look of a gimmick tile. */
export function defaultGimmickLook(id: number): GimmickLook {
  void id;
  return { on: true, warn: false, frame: 0, sw: 0 };
}
