// Small, stable helpers for procedural pixel art.
// Everything works on integer pixel positions; nothing is ever smoothed.

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  const ctx = c.getContext('2d');
  if (ctx) ctx.imageSmoothingEnabled = false;
  return c;
}

export function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.imageSmoothingEnabled = false;
  return ctx;
}

/**
 * Draw a pixel map: each string is a row, each character a pixel.
 * Characters missing from the palette (conventionally '.' or ' ') are transparent.
 */
export function drawPixelMap(
  ctx: CanvasRenderingContext2D,
  rows: string[],
  palette: Record<string, string>,
  ox = 0,
  oy = 0,
): void {
  ox = Math.round(ox);
  oy = Math.round(oy);
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y];
    let x = 0;
    while (x < row.length) {
      const col = palette[row[x]];
      if (!col) {
        x++;
        continue;
      }
      // merge horizontal runs of the same colour into one fillRect
      let run = 1;
      while (x + run < row.length && palette[row[x + run]] === col) run++;
      ctx.fillStyle = col;
      ctx.fillRect(ox + x, oy + y, run, 1);
      x += run;
    }
  }
}

/** Nearest-neighbour integer upscale. */
export function scaleCanvas(src: HTMLCanvasElement, s: number): HTMLCanvasElement {
  const k = Math.max(1, Math.round(s));
  const out = makeCanvas(src.width * k, src.height * k);
  const ctx = ctx2d(out);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src, 0, 0, out.width, out.height);
  return out;
}

/** Horizontally mirrored copy. */
export function flipH(src: HTMLCanvasElement): HTMLCanvasElement {
  const out = makeCanvas(src.width, src.height);
  const ctx = ctx2d(out);
  ctx.translate(src.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(src, 0, 0);
  return out;
}

// ---------------------------------------------------------------------------
// Colour helpers

function parseHex(hex: string): [number, number, number] {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b);
}

/** Linear mix of two hex colours, t=0 → a, t=1 → b. */
export function mixHex(a: string, b: string, t: number): string {
  const [r1, g1, b1] = parseHex(a);
  const [r2, g2, b2] = parseHex(b);
  return toHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

export function darken(hex: string, t: number): string {
  return mixHex(hex, '#101522', t);
}

export function lighten(hex: string, t: number): string {
  return mixHex(hex, '#ffffff', t);
}

// ---------------------------------------------------------------------------
// Pixel grid: draw shapes into a sparse colour buffer, auto-outline, then blit.

export class PixGrid {
  readonly w: number;
  readonly h: number;
  readonly px: (string | null)[];
  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.px = new Array<string | null>(w * h).fill(null);
  }
  inside(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.w && y < this.h;
  }
  get(x: number, y: number): string | null {
    return this.inside(x, y) ? this.px[y * this.w + x] : null;
  }
  set(x: number, y: number, c: string | null): void {
    x = Math.round(x);
    y = Math.round(y);
    if (this.inside(x, y)) this.px[y * this.w + x] = c;
  }
  rect(x: number, y: number, w: number, h: number, c: string | null): void {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c);
  }
  hline(x: number, y: number, w: number, c: string | null): void {
    this.rect(x, y, w, 1, c);
  }
  vline(x: number, y: number, h: number, c: string | null): void {
    this.rect(x, y, 1, h, c);
  }
  /** Paint a pixel map; '.'/' ' or unknown chars are skipped. */
  map(rows: string[], pal: Record<string, string>, ox: number, oy: number): void {
    for (let y = 0; y < rows.length; y++)
      for (let x = 0; x < rows[y].length; x++) {
        const c = pal[rows[y][x]];
        if (c) this.set(ox + x, oy + y, c);
      }
  }
  /** Add an outline (4-neighbour, optionally 8) around all filled pixels. */
  outline(color: string, diagonal = false): void {
    const add: number[] = [];
    for (let y = 0; y < this.h; y++)
      for (let x = 0; x < this.w; x++) {
        if (this.px[y * this.w + x]) continue;
        const n =
          this.get(x - 1, y) || this.get(x + 1, y) || this.get(x, y - 1) || this.get(x, y + 1) ||
          (diagonal && (this.get(x - 1, y - 1) || this.get(x + 1, y - 1) || this.get(x - 1, y + 1) || this.get(x + 1, y + 1)));
        if (n) add.push(y * this.w + x);
      }
    for (const i of add) this.px[i] = color;
  }
  /** Composite another grid on top at an offset. */
  blit(src: PixGrid, ox = 0, oy = 0): void {
    for (let y = 0; y < src.h; y++)
      for (let x = 0; x < src.w; x++) {
        const c = src.px[y * src.w + x];
        if (c) this.set(ox + x, oy + y, c);
      }
  }
  draw(ctx: CanvasRenderingContext2D, ox = 0, oy = 0): void {
    for (let y = 0; y < this.h; y++) {
      let x = 0;
      while (x < this.w) {
        const c = this.px[y * this.w + x];
        if (!c) {
          x++;
          continue;
        }
        let run = 1;
        while (x + run < this.w && this.px[y * this.w + x + run] === c) run++;
        ctx.fillStyle = c;
        ctx.fillRect(ox + x, oy + y, run, 1);
        x += run;
      }
    }
  }
  toCanvas(): HTMLCanvasElement {
    const c = makeCanvas(this.w, this.h);
    this.draw(ctx2d(c));
    return c;
  }
}

/** Cache helper for data URLs. */
const urlCache = new Map<string, string>();
export function cachedURL(key: string, make: () => HTMLCanvasElement): string {
  let u = urlCache.get(key);
  if (!u) {
    u = make().toDataURL('image/png');
    urlCache.set(key, u);
  }
  return u;
}
