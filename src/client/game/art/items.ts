// Shop / inventory icons, My Room furniture sprites and the room interior.
// All procedural pixel art on a 1px grid, cached.

import { BODY_COLORS, ITEMS, ROOM_FLOOR_ROW, ROOM_H, ROOM_W, getItem, type Look } from '../../../shared/cosmetics.ts';
import { PixGrid, cachedURL, ctx2d, darken, lighten, makeCanvas, mixHex, scaleCanvas } from './canvas.ts';
import { getCharFrame } from './character.ts';

const OUT = '#141a2b';
const CELL = 16;

type Ramp = [string, string, string]; // highlight, base, shadow

const WOOD: Ramp = ['#d6995c', '#a8693a', '#7a4526'];
const WOOD_DEEP = '#55301f';
const DWOOD: Ramp = ['#8a5a3a', '#6b4029', '#4a2a1c'];
const WHITE: Ramp = ['#ffffff', '#e2e9f3', '#a9b6cb'];
const METAL: Ramp = ['#c3cfdf', '#8c9ab3', '#5b6680'];
const DARK: Ramp = ['#4a5468', '#2f374a', '#1e2333'];
const LEAF: Ramp = ['#b6f04a', '#58c060', '#2a8a4c'];
const LEAF_DEEP = '#1d5a3a';
const TERRA: Ramp = ['#f0a070', '#c8643c', '#8a3d26'];
const GOLD: Ramp = ['#fff0a6', '#ffd65c', '#c98f2a'];
const GOLD_DEEP = '#8a5a1a';

/** Fill a rect with a simple 3-tone bevel: top/left highlight, bottom/right shadow. */
function box(g: PixGrid, x: number, y: number, w: number, h: number, r: Ramp, bevel = true) {
  g.rect(x, y, w, h, r[1]);
  if (!bevel) return;
  g.hline(x, y, w, r[0]);
  g.vline(x, y, h, r[0]);
  g.hline(x, y + h - 1, w, r[2]);
  g.vline(x + w - 1, y, h, r[2]);
}

function ellipse(g: PixGrid, cx: number, cy: number, rx: number, ry: number, col: (x: number, y: number, dx: number, dy: number) => string | null) {
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
    for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
      const dx = (x + 0.5 - cx) / rx;
      const dy = (y + 0.5 - cy) / ry;
      if (dx * dx + dy * dy <= 1) {
        const c = col(x, y, dx, dy);
        if (c) g.set(x, y, c);
      }
    }
}


// 3x5 pixel font for tiny signage
const GLYPHS: Record<string, string[]> = {
  B: ['##.', '#.#', '##.', '#.#', '##.'],
  R: ['##.', '#.#', '##.', '#.#', '#.#'],
  U: ['#.#', '#.#', '#.#', '#.#', '###'],
  S: ['.##', '#..', '.#.', '..#', '##.'],
  H: ['#.#', '#.#', '###', '#.#', '#.#'],
};
function text(g: PixGrid, str: string, x: number, y: number, c: string) {
  for (const ch of str) {
    const gl = GLYPHS[ch];
    if (gl) g.map(gl, { '#': c }, x, y);
    x += 4;
  }
}

// ---------------------------------------------------------------------------
// Furniture

type Painter = (g: PixGrid) => void;

const FURNITURE: Record<string, Painter> = {
  r_bed(g) {
    // headboard
    box(g, 1, 5, 8, 26, WOOD);
    g.hline(2, 4, 6, WOOD[0]);
    g.rect(3, 8, 4, 9, WOOD[2]);
    g.rect(3, 8, 4, 1, DWOOD[2]);
    g.set(4, 10, WOOD[1]);
    // footboard
    box(g, 41, 15, 6, 16, WOOD);
    g.hline(42, 14, 4, WOOD[0]);
    // side rail
    box(g, 9, 24, 32, 4, WOOD);
    g.hline(9, 27, 32, WOOD_DEEP);
    // legs
    g.rect(10, 28, 2, 3, WOOD_DEEP);
    g.rect(38, 28, 2, 3, WOOD_DEEP);
    // mattress
    box(g, 9, 18, 32, 6, WHITE);
    // pillow
    g.rect(10, 13, 9, 6, WHITE[1]);
    g.hline(11, 12, 7, WHITE[0]);
    g.hline(10, 13, 9, WHITE[0]);
    g.hline(11, 18, 7, WHITE[2]);
    g.vline(18, 14, 4, WHITE[2]);
    g.set(10, 18, null);
    // blanket (blue with stripe), folded top edge
    const B: Ramp = ['#9bb5ff', '#5b86f5', '#2f4fb8'];
    g.rect(19, 15, 22, 11, B[1]);
    g.hline(19, 15, 22, B[0]);
    g.hline(19, 16, 22, '#e2e9f3'); // sheet fold
    g.hline(19, 17, 22, B[0]);
    for (let x = 19; x < 41; x++) {
      g.set(x, 21, (x & 1) === 0 ? '#ffd65c' : B[1]);
      g.set(x, 25, B[2]);
    }
    g.vline(19, 15, 11, B[2]);
    g.rect(40, 15, 1, 11, B[2]);
    g.hline(20, 26, 20, B[2]);
    g.outline(OUT);
  },
  r_desk(g) {
    // top
    box(g, 1, 13, 30, 3, WOOD);
    g.hline(1, 16, 30, WOOD_DEEP);
    // left leg
    box(g, 2, 17, 3, 14, DWOOD);
    // drawers
    box(g, 18, 17, 12, 14, WOOD);
    g.hline(19, 23, 10, WOOD[2]);
    g.hline(19, 24, 10, WOOD[0]);
    g.hline(22, 20, 4, WOOD_DEEP);
    g.hline(22, 27, 4, WOOD_DEEP);
    // laptop
    box(g, 9, 4, 11, 8, DARK);
    g.rect(10, 5, 9, 6, '#23334d');
    g.hline(11, 6, 4, '#55ddf5');
    g.hline(11, 8, 6, '#9eadc4');
    g.hline(11, 9, 3, '#9eadc4');
    g.hline(8, 12, 14, METAL[0]);
    g.set(21, 12, METAL[2]);
    // mug
    box(g, 23, 8, 4, 5, ['#ff8a96', '#ff6475', '#b8304a']);
    g.set(27, 9, '#ff6475');
    g.set(28, 10, '#ff6475');
    g.set(27, 11, '#ff6475');
    g.set(24, 7, '#6b4029');
    g.set(25, 7, '#6b4029');
    // pencil cup
    box(g, 3, 9, 3, 4, METAL);
    g.set(3, 7, '#ffd65c');
    g.set(3, 8, '#ffd65c');
    g.set(5, 6, '#58e6a5');
    g.set(5, 7, '#58e6a5');
    g.set(5, 8, '#58e6a5');
    g.outline(OUT);
  },
  r_chair(g) {
    const C: Ramp = ['#ff9aa2', '#e8434f', '#a8283f'];
    // backrest
    box(g, 3, 6, 10, 12, C);
    g.hline(4, 5, 8, C[0]);
    g.rect(5, 8, 6, 1, C[0]);
    g.vline(8, 9, 7, C[2]);
    // seat
    box(g, 2, 18, 12, 3, C);
    g.hline(2, 21, 12, DARK[1]);
    // post + legs (office chair)
    g.rect(7, 22, 2, 5, METAL[1]);
    g.vline(7, 22, 5, METAL[0]);
    g.hline(3, 27, 10, METAL[2]);
    g.hline(4, 26, 8, METAL[1]);
    g.rect(2, 28, 2, 2, DARK[1]);
    g.rect(12, 28, 2, 2, DARK[1]);
    g.rect(7, 28, 2, 2, DARK[1]);
    g.outline(OUT);
  },
  r_plant(g) {
    // pot
    box(g, 3, 20, 10, 3, TERRA);
    box(g, 4, 23, 8, 8, TERRA);
    g.hline(4, 23, 8, TERRA[2]);
    g.hline(5, 26, 6, TERRA[0]);
    // leaves (monstera-ish)
    const L = { a: LEAF[0], b: LEAF[1], c: LEAF[2], d: LEAF_DEEP, s: '#6b4029' };
    g.map(
      [
        '......a.......',
        '.....abb......',
        '..aa.abb..ab..',
        '.abbb.bc.abbc.',
        '.abbbc.cabbbc.',
        'abbbbcc.bbbbc.',
        'abcbbc.dbbcbbc',
        '.bbcbbcabbccc.',
        '..bccbbbcbcc..',
        '.abbcdsbdbcbb.',
        'abbbbdsdbbbbbc',
        'abccc.s.cccbbc',
        '.cc..dsd..ccc.',
        '.....dsd......',
        '......s.......',
        '......s.......',
        '.....dsd......',
      ],
      L,
      1,
      3,
    );
    g.outline(OUT);
  },
  r_lamp(g) {
    // shade
    const S: Ramp = ['#fff6d6', '#ffe08a', '#e0a82e'];
    g.map(
      [
        '....aaaaa...',
        '...abbbbbc..',
        '...abbbbbc..',
        '..abbbbbbbc.',
        '..abbbbbbbc.',
        '.abbbbbbbbbc',
        '.ccccccccccc',
      ],
      { a: S[0], b: S[1], c: S[2] },
      2,
      3,
    );
    // glow under shade
    g.hline(5, 10, 6, '#fff6d6');
    // pole
    g.rect(7, 11, 2, 16, METAL[1]);
    g.vline(7, 11, 16, METAL[0]);
    g.set(9, 15, METAL[2]);
    g.set(10, 16, METAL[2]);
    // base
    g.rect(4, 27, 8, 2, METAL[1]);
    g.hline(5, 26, 6, METAL[0]);
    g.hline(3, 29, 10, METAL[2]);
    g.outline(OUT);
  },
  r_shelf(g) {
    box(g, 1, 1, 30, 46, WOOD);
    // back panel
    g.rect(3, 3, 26, 42, DWOOD[2]);
    const shelves = [15, 30, 44];
    for (const y of shelves) {
      g.hline(3, y, 26, WOOD[0]);
      g.hline(3, y + 1, 26, WOOD[2]);
    }
    const books = [
      ['#ff6475', '#b8304a'],
      ['#55ddf5', '#2a8fb8'],
      ['#ffd65c', '#c98f2a'],
      ['#58e6a5', '#2a9a6c'],
      ['#a77bff', '#6a3fc2'],
      ['#e2e9f3', '#9aa8bf'],
      ['#ff9a3d', '#c05a14'],
    ];
    let k = 0;
    const row = (top: number, bottom: number, x0: number, x1: number) => {
      let x = x0;
      while (x < x1) {
        const [lt, dk] = books[k % books.length];
        const bw = 2 + ((k * 7) % 3 === 0 ? 1 : 0);
        const bh = bottom - top - ((k * 5) % 4);
        if (x + bw > x1) break;
        g.rect(x, bottom - bh, bw, bh, lt);
        g.vline(x + bw - 1, bottom - bh, bh, dk);
        g.set(x, bottom - bh + 2, dk);
        if (bw === 3) g.hline(x, bottom - bh + 3, 2, '#f2f5fa');
        x += bw + (k % 4 === 3 ? 1 : 0);
        k++;
      }
    };
    row(4, 15, 3, 21);
    // little globe on shelf 1
    ellipse(g, 25, 11, 3, 3, (_x, _y, dx, dy) => (dx + dy < -0.6 ? '#b4f4ff' : (dx * 3 + dy * 2) % 2 > 0.6 ? '#58c060' : '#55ddf5'));
    g.hline(24, 14, 3, METAL[1]);
    row(19, 30, 3, 29);
    // shelf 3: books + a cube toy
    row(34, 44, 3, 18);
    box(g, 21, 38, 6, 6, ['#b4f4ff', '#55ddf5', '#2a8fb8']);
    g.set(23, 40, '#101522');
    g.set(25, 40, '#101522');
    g.outline(OUT);
  },
  r_sofa(g) {
    const S: Ramp = ['#6fe0cc', '#2fb5a0', '#1f7f74'];
    const deep = '#155a55';
    // back
    box(g, 4, 9, 40, 13, S);
    g.hline(5, 8, 38, S[0]);
    g.vline(24, 10, 11, S[2]);
    g.vline(25, 10, 11, S[0]);
    // buttons
    for (const x of [10, 17, 31, 38]) g.set(x, 14, S[2]);
    // seat cushions
    box(g, 7, 21, 17, 6, S);
    box(g, 24, 21, 17, 6, S);
    g.hline(8, 21, 15, S[0]);
    g.hline(25, 21, 15, S[0]);
    // arms
    box(g, 1, 14, 7, 15, S);
    g.hline(2, 13, 5, S[0]);
    box(g, 40, 14, 7, 15, S);
    g.hline(41, 13, 5, S[0]);
    g.vline(7, 15, 13, deep);
    g.vline(40, 15, 13, deep);
    // base
    g.rect(2, 27, 44, 2, deep);
    g.rect(3, 29, 2, 2, WOOD_DEEP);
    g.rect(43, 29, 2, 2, WOOD_DEEP);
    // throw pillow
    box(g, 33, 16, 6, 5, ['#fff2b0', '#ffd65c', '#c98f2a']);
    g.outline(OUT);
  },
  r_tv(g) {
    // cabinet
    box(g, 2, 23, 28, 8, WOOD);
    g.vline(15, 24, 6, WOOD[2]);
    g.vline(16, 24, 6, WOOD[0]);
    g.set(13, 26, WOOD_DEEP);
    g.set(18, 26, WOOD_DEEP);
    // stand
    g.rect(13, 20, 6, 3, DARK[1]);
    g.hline(11, 22, 10, DARK[0]);
    // monitor bezel
    box(g, 2, 3, 28, 17, DARK);
    // screen: tiny race scene
    const sx = 4;
    const sy = 5;
    for (let y = 0; y < 13; y++) g.hline(sx, sy + y, 24, y < 5 ? '#2a8fb8' : y < 9 ? '#55ddf5' : '#58c060');
    g.hline(sx, sy + 9, 24, '#b6f04a');
    g.rect(sx, sy + 10, 24, 3, '#a8693a');
    g.hline(sx + 2, sy + 2, 3, '#b4f4ff'); // cloud
    g.hline(sx + 1, sy + 3, 5, '#b4f4ff');
    g.rect(sx + 14, sy + 5, 5, 2, '#a8693a'); // platform
    g.hline(sx + 14, sy + 5, 5, '#b6f04a');
    g.rect(sx + 7, sy + 6, 3, 3, '#ffd65c'); // racer
    g.set(sx + 9, sy + 7, '#101522');
    g.rect(sx + 21, sy + 3, 1, 6, '#f2f5fa'); // goal flag
    g.rect(sx + 22, sy + 3, 2, 2, '#ff6475');
    // gloss
    g.set(sx + 22, sy + 10, '#ffffff');
    // power led
    g.set(27, 19, '#58e6a5');
    g.outline(OUT);
  },
  r_arcade(g) {
    const P: Ramp = ['#d9c4ff', '#a77bff', '#6a3fc2'];
    const deep = '#4a2a96';
    // main cabinet silhouette
    box(g, 4, 2, 24, 45, P);
    // marquee
    g.rect(5, 3, 22, 7, '#ffd65c');
    g.hline(5, 3, 22, '#fff0a6');
    g.hline(5, 9, 22, '#c98f2a');
    // "BR" lettering
    text(g, 'BR', 12, 4, '#7c1d30');
    g.set(22, 5, '#ff6475');
    g.set(23, 6, '#ff6475');
    g.set(22, 7, '#ff6475');
    // screen bezel + screen
    g.rect(5, 10, 22, 14, deep);
    g.rect(7, 12, 18, 10, '#101522');
    for (let y = 12; y < 22; y += 2) g.hline(7, y, 18, '#141c30');
    g.rect(10, 18, 3, 3, '#ff6475'); // tiny racer
    g.set(12, 19, '#101522');
    g.hline(7, 21, 18, '#58e6a5');
    g.rect(18, 15, 4, 1, '#55ddf5');
    g.set(22, 13, '#ffffff');
    g.set(21, 13, '#b4f4ff');
    // control panel (sticks out)
    g.rect(2, 24, 28, 5, DARK[1]);
    g.hline(2, 24, 28, DARK[0]);
    g.hline(2, 28, 28, DARK[2]);
    // joystick
    g.vline(9, 21, 3, METAL[1]);
    g.rect(8, 20, 3, 2, '#ff6475');
    g.set(8, 20, '#ffb3ba');
    // buttons
    g.rect(17, 25, 2, 1, '#55ddf5');
    g.rect(21, 25, 2, 1, '#ffd65c');
    g.rect(25, 25, 2, 1, '#58e6a5');
    // lower body: coin door + side stripes
    g.rect(12, 33, 8, 9, DARK[1]);
    g.hline(12, 33, 8, DARK[0]);
    g.rect(14, 35, 1, 3, '#ff6475');
    g.rect(17, 35, 1, 3, '#ff6475');
    g.hline(13, 40, 6, DARK[2]);
    g.vline(6, 30, 16, P[0]);
    g.vline(25, 30, 16, deep);
    g.hline(4, 46, 24, deep);
    g.outline(OUT);
  },
  r_tank(g) {
    // stand
    box(g, 3, 23, 26, 8, DWOOD);
    g.vline(15, 24, 6, DWOOD[2]);
    g.vline(16, 24, 6, DWOOD[0]);
    // tank frame
    box(g, 2, 3, 28, 20, DARK);
    g.hline(2, 3, 28, METAL[1]);
    g.hline(2, 4, 28, METAL[2]);
    // water
    for (let y = 6; y < 21; y++) g.hline(3, y, 26, y < 9 ? '#55ddf5' : y < 15 ? '#3fb8d8' : '#2a8fb8');
    g.hline(3, 5, 26, '#b4f4ff');
    // sand
    for (let x = 3; x < 29; x++) {
      g.set(x, 20, '#f2d08a');
      if (x % 3 !== 0) g.set(x, 19, '#e8c070');
    }
    // weeds
    const weed = (x: number, h: number) => {
      for (let i = 0; i < h; i++) g.set(x + ((i >> 1) & 1), 19 - i, i % 2 ? LEAF[1] : LEAF[2]);
    };
    weed(5, 9);
    weed(8, 6);
    weed(25, 10);
    // rock
    g.rect(19, 17, 4, 3, '#8c9ab3');
    g.hline(19, 17, 4, '#c3cfdf');
    // fish
    g.map(['.oo.o', 'oooOo', '.oo.o'], { o: '#ff9a3d', O: '#101522' }, 12, 9);
    g.map(['o.yy.', 'oyyYy', 'o.yy.'], { y: '#ffd65c', Y: '#101522' }, 18, 13);
    // bubbles
    g.set(14, 7, '#e8feff');
    g.set(15, 6, '#e8feff');
    g.set(23, 10, '#e8feff');
    // glass shine
    g.vline(27, 7, 4, '#e8feff');
    g.vline(26, 8, 2, '#b4f4ff');
    g.outline(OUT);
  },
  r_rug(g) {
    ellipse(g, 24, 10.5, 22.5, 4.6, (_x, _y, dx, dy) => {
      const r = Math.sqrt(dx * dx + dy * dy);
      if (r > 0.88) return '#b8304a';
      if (r > 0.74) return '#ffd65c';
      if (r > 0.55) return '#ff6475';
      if (r > 0.42) return '#ffb3ba';
      return '#ff6475';
    });
    g.outline(OUT);
  },
  r_window(g) {
    // frame
    box(g, 2, 2, 28, 24, WHITE);
    // glass panes
    for (const [x, y] of [
      [4, 4],
      [17, 4],
      [4, 15],
      [17, 15],
    ] as const) {
      for (let j = 0; j < 9; j++) g.hline(x, y + j, 11, y + j < 12 ? '#55ddf5' : '#8fe8f8');
    }
    // clouds
    g.hline(6, 8, 4, '#f2f5fa');
    g.hline(5, 9, 7, '#f2f5fa');
    g.hline(20, 17, 3, '#f2f5fa');
    g.hline(19, 18, 6, '#f2f5fa');
    // light streaks
    g.set(12, 5, '#e8feff');
    g.set(11, 6, '#e8feff');
    g.set(10, 7, '#e8feff');
    g.set(25, 16, '#e8feff');
    g.set(24, 17, '#e8feff');
    // sill
    box(g, 1, 26, 30, 3, WHITE);
    g.hline(1, 29, 30, WHITE[2]);
    // curtain tie folds
    const C: Ramp = ['#ffb3ba', '#ff6475', '#b8304a'];
    for (let y = 2; y < 18; y++) {
      const w = y < 12 ? 3 : 3 - Math.floor((y - 12) / 2);
      g.hline(1, y, Math.max(1, w), C[1]);
      g.set(1, y, C[0]);
      g.hline(31 - Math.max(1, w), y, Math.max(1, w), C[1]);
      g.set(30, y, C[2]);
    }
    g.hline(0, 1, 32, C[2]);
    g.outline(OUT);
  },
  r_poster(g) {
    // paper
    box(g, 3, 2, 26, 28, ['#2a3a5a', '#23334d', '#19243a']);
    // diagonal speed stripes
    for (let y = 3; y < 29; y++)
      for (let x = 4; x < 28; x++) if ((x + y) % 9 === 0 || (x + y) % 9 === 1) g.set(x, y, '#2f4268');
    // checkered flag band
    for (let x = 4; x < 28; x++) {
      g.set(x, 4, ((x >> 1) & 1) === 0 ? '#f2f5fa' : '#101522');
      g.set(x, 5, ((x >> 1) & 1) === 1 ? '#f2f5fa' : '#101522');
    }
    // sun / burst
    ellipse(g, 20, 12, 5, 5, (_x, _y, dx, dy) => (dx + dy < -0.5 ? '#fff2b0' : '#ffd65c'));
    // block character dashing
    g.map(
      [
        '...oooooo.',
        '..obbbbbbo',
        '.oblbbbbbo',
        'oobbbbkbko',
        '..bbbbkbko',
        '.obbbbbbbo',
        '..obddddo.',
        '...o.o.o..',
      ],
      { o: OUT, b: '#ff6475', l: '#ffb3ba', d: '#b8304a', k: '#101522' },
      7,
      11,
    );
    // speed lines
    g.hline(4, 14, 3, '#55ddf5');
    g.hline(4, 16, 2, '#55ddf5');
    g.hline(4, 18, 3, '#9eadc4');
    // title bar
    g.rect(4, 21, 24, 8, '#ffd65c');
    g.hline(4, 21, 24, '#fff2b0');
    g.hline(4, 28, 24, '#c98f2a');
    text(g, 'RUSH', 8, 23, '#101522');
    // tape
    g.rect(2, 1, 3, 2, '#fff2b0');
    g.rect(27, 1, 3, 2, '#fff2b0');
    g.outline(OUT);
  },
  r_clock(g) {
    ellipse(g, 8, 8, 6.6, 6.6, (_x, _y, dx, dy) => {
      const r = Math.sqrt(dx * dx + dy * dy);
      if (r > 0.82) return dx + dy < 0 ? '#ff8a96' : '#b8304a';
      return dx + dy < -0.9 ? '#ffffff' : '#f2f5fa';
    });
    // ticks
    g.set(8, 3, '#5b6680');
    g.set(13, 8, '#5b6680');
    g.set(8, 13, '#5b6680');
    g.set(3, 8, '#5b6680');
    // hands
    g.vline(8, 5, 4, '#101522');
    g.hline(8, 8, 3, '#101522');
    g.set(8, 8, '#ff6475');
    g.set(7, 1, '#b8304a');
    g.set(8, 1, '#ff6475');
    g.outline(OUT);
  },
  r_shelfw(g) {
    // board
    box(g, 1, 11, 30, 3, WOOD);
    g.rect(4, 14, 2, 1, DWOOD[1]);
    g.rect(26, 14, 2, 1, DWOOD[1]);
    // small plant
    box(g, 3, 7, 5, 4, TERRA);
    g.map(['.a.a.', 'abbab', '.bcb.'], { a: LEAF[0], b: LEAF[1], c: LEAF[2] }, 3, 4);
    // books
    g.rect(10, 3, 2, 8, '#55ddf5');
    g.vline(11, 3, 8, '#2a8fb8');
    g.rect(12, 4, 2, 7, '#ff6475');
    g.vline(13, 4, 7, '#b8304a');
    g.rect(14, 2, 2, 9, '#ffd65c');
    g.vline(15, 2, 9, '#c98f2a');
    // leaning book
    g.map(['..gg', '.ggg', 'ggg.', 'gg..', 'g...'].map((r) => r), { g: '#58e6a5' }, 16, 6);
    // mini trophy
    g.map(['abbbc', 'abbbc', '.bbc.', '..b..', '.ddd.'], { a: GOLD[0], b: GOLD[1], c: GOLD[2], d: DWOOD[1] }, 22, 5);
    g.set(27, 9, '#a77bff');
    g.set(28, 9, '#a77bff');
    g.set(27, 10, '#6a3fc2');
    g.set(28, 10, '#6a3fc2');
    g.outline(OUT);
  },
  r_trophy(g) {
    g.map(
      [
        '..aaaaaaaaa...',
        'aabbbbbbbbbcc.',
        'a.abbbbbbbbc.c',
        'a.abbwbbbbbc.c',
        'a.abwwwbbbbc.c',
        '.a.abwbbbbc.c.',
        '..aabbbbbbcc..',
        '....abbbbc....',
        '.....abbc.....',
        '......bc......',
        '......bc......',
        '.....abbc.....',
        '....abbbcc....',
      ],
      { a: GOLD[0], b: GOLD[1], c: GOLD[2], w: '#ffffff' },
      1,
      6,
    );
    // pedestal
    box(g, 3, 19, 10, 4, DWOOD);
    box(g, 2, 23, 12, 7, DWOOD);
    g.rect(5, 25, 6, 3, GOLD[1]);
    g.hline(5, 25, 6, GOLD[0]);
    g.set(7, 26, GOLD_DEEP);
    g.set(8, 26, GOLD_DEEP);
    // sparkle
    g.set(13, 3, '#fff6d6');
    g.set(13, 5, '#fff6d6');
    g.set(12, 4, '#fff6d6');
    g.set(14, 4, '#fff6d6');
    g.outline(OUT);
  },
  r_cake(g) {
    // plate
    g.hline(1, 13, 14, WHITE[1]);
    g.hline(2, 14, 12, WHITE[2]);
    // cake body
    box(g, 2, 8, 12, 5, ['#f7d2a6', '#e8a868', '#b57a4e']);
    g.hline(2, 10, 12, '#ff7ad1');
    // frosting w/ drips
    g.hline(2, 7, 12, '#ffffff');
    g.hline(3, 6, 10, '#ffffff');
    g.set(4, 8, '#ffffff');
    g.set(8, 8, '#ffffff');
    g.set(8, 9, '#ffffff');
    g.set(12, 8, '#ffffff');
    // strawberries
    g.set(4, 5, '#ff6475');
    g.set(11, 5, '#ff6475');
    // candle + flame
    g.rect(7, 3, 2, 3, '#55ddf5');
    g.set(7, 4, '#f2f5fa');
    g.set(8, 1, '#ffd65c');
    g.set(7, 2, '#ff9a3d');
    g.set(8, 2, '#fff2b0');
    g.outline(OUT);
  },
};

const furnGridCache = new Map<string, PixGrid>();
function furnitureGrid(id: string): PixGrid {
  let g = furnGridCache.get(id);
  if (!g) {
    const it = getItem(id);
    const [cw, ch] = it?.size ?? [1, 1];
    g = new PixGrid(cw * CELL, ch * CELL);
    (FURNITURE[id] ?? missing)(g);
    furnGridCache.set(id, g);
  }
  return g;
}

function missing(g: PixGrid) {
  box(g, 1, 1, g.w - 2, g.h - 2, METAL);
  g.outline(OUT);
}

const furnCache = new Map<string, HTMLCanvasElement>();
export function getFurnitureSprite(itemId: string): HTMLCanvasElement {
  let c = furnCache.get(itemId);
  if (!c) {
    c = furnitureGrid(itemId).toCanvas();
    furnCache.set(itemId, c);
  }
  return c;
}

/** 2x reduction that keeps the dominant colour of each 2x2 block, then re-outlines. */
function halve(src: PixGrid): PixGrid {
  const out = new PixGrid(Math.ceil(src.w / 2), Math.ceil(src.h / 2));
  for (let y = 0; y < out.h; y++)
    for (let x = 0; x < out.w; x++) {
      const counts = new Map<string, number>();
      let empty = 0;
      for (const [dx, dy] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ]) {
        const c = src.get(x * 2 + dx, y * 2 + dy);
        if (!c) empty++;
        else counts.set(c, (counts.get(c) ?? 0) + (c === OUT ? 0.6 : 1));
      }
      if (empty >= 3) continue;
      let best: string | null = null;
      let bn = -1;
      for (const [c, n] of counts) if (n > bn) [best, bn] = [c, n];
      if (best === OUT && counts.size > 1 && empty === 0) {
        // interior detail line: keep it only if dominant
        let alt: string | null = null;
        let an = -1;
        for (const [c, n] of counts) if (c !== OUT && n > an) [alt, an] = [c, n];
        if (an >= bn) best = alt;
      }
      if (best === OUT && empty > 0) continue; // drop silhouette outline; re-added below
      out.set(x, y, best);
    }
  out.outline(OUT);
  return out;
}

// ---------------------------------------------------------------------------
// Room patterns

interface Pat {
  wall: (x: number, y: number) => string;
  trim: Ramp;
}

function hash2(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const WALLS: Record<string, Pat> = {
  w_plain: {
    trim: ['#e2e9f3', '#b7c3d6', '#7f8ca6'],
    wall: (x, y) => {
      if (x % 56 === 0) return '#33476a';
      if (x % 56 === 1) return '#4d6590';
      return hash2(x, y) < 0.04 ? '#3f5680' : '#435b85';
    },
  },
  w_stripe: {
    trim: ['#fff2b0', '#e8c070', '#a8771a'],
    wall: (x) => {
      const m = x % 12;
      if (m < 6) return m === 0 ? '#56789f' : '#4b6994';
      return m === 6 ? '#3c5680' : m === 9 ? '#6d86ad' : '#425f8a';
    },
  },
  w_brick: {
    trim: ['#d6995c', '#a8693a', '#7a4526'],
    wall: (x, y) => {
      const row = Math.floor(y / 8);
      const off = row % 2 ? 8 : 0;
      const bx = (x + off) % 16;
      const by = y % 8;
      if (by === 7 || bx === 15) return '#6e3a30';
      const tone = hash2(Math.floor((x + off) / 16), row);
      const base = tone < 0.33 ? '#a8553f' : tone < 0.66 ? '#b45e45' : '#9a4c39';
      if (by === 0) return lighten(base, 0.18);
      if (by === 6 || bx === 14) return darken(base, 0.18);
      return hash2(x, y) < 0.06 ? darken(base, 0.1) : base;
    },
  },
  w_wood: {
    trim: ['#8a5a3a', '#6b4029', '#4a2a1c'],
    wall: (x, y) => {
      const p = Math.floor(x / 10);
      const m = x % 10;
      const off = Math.floor(hash2(p, 3) * 60);
      if (m === 9) return '#5a3520';
      if (m === 0) return '#c4875a';
      if ((y + off) % 41 === 0 && m > 1 && m < 8) return '#6b4029';
      const tone = hash2(p, 1) < 0.5 ? '#a8693a' : '#9a5f34';
      if ((y * 3 + off + m * 7) % 23 === 0) return '#8a5530';
      return tone;
    },
  },
  w_star: {
    trim: ['#4a5468', '#2f374a', '#1e2333'],
    wall: (x, y) => {
      const cx = Math.floor(x / 14);
      const cy = Math.floor(y / 14);
      const r = hash2(cx, cy);
      const sx = cx * 14 + 3 + Math.floor(hash2(cy, cx) * 8);
      const sy = cy * 14 + 3 + Math.floor(r * 8);
      const dx = x - sx;
      const dy = y - sy;
      if (r < 0.14 && ((Math.abs(dx) <= 1 && dy === 0) || (Math.abs(dy) <= 1 && dx === 0))) return dx === 0 && dy === 0 ? '#ffffff' : '#ffd65c';
      if (r >= 0.3 && r < 0.62 && dx === 0 && dy === 0) return r < 0.46 ? '#7c93d6' : '#d9d3a6';
      return y < 40 ? '#1c2545' : y < 70 ? '#202b50' : '#25315a';
    },
  },
  w_check: {
    trim: ['#f2f5fa', '#c3cfdf', '#8c9ab3'],
    wall: (x, y) => {
      const a = (Math.floor(x / 8) + Math.floor(y / 8)) % 2;
      const lx = x % 8;
      const ly = y % 8;
      if (a) return lx === 0 || ly === 0 ? '#86ad9c' : '#7aa392';
      return lx === 0 || ly === 0 ? '#c2cfb2' : '#b6c6a8';
    },
  },
};

interface FloorPat {
  /** u: x in px (perspective-corrected around centre), v: depth row index, t: depth 0 back..1 front */
  px: (u: number, row: number, fy: number, t: number, x: number) => string;
  edge: Ramp;
}

const FLOORS: Record<string, FloorPat> = {
  fl_wood: {
    edge: ['#a8693a', '#6b4029', '#3a2216'],
    px: (u, row, fy) => {
      if (fy === 0) return '#6b4029';
      const len = 40;
      const off = (row * 17) % len;
      const m = (((u + off) % len) + len) % len;
      if (m === 0) return '#6b4029';
      const tone = hash2(Math.floor((u + off) / len), row) < 0.5 ? '#c4875a' : '#b77b4e';
      if (fy === 1) return lighten(tone, 0.12);
      return hash2(Math.floor(u), row * 7 + fy) < 0.05 ? '#a06a42' : tone;
    },
  },
  fl_tile: {
    edge: ['#c3cfdf', '#8c9ab3', '#4a5468'],
    px: (u, row, fy) => {
      const m = ((Math.floor(u) % 20) + 20) % 20;
      if (fy === 0 || m === 0) return '#8c9ab3';
      const a = (Math.floor(u / 20) + row) % 2;
      const base = a ? '#e2e9f3' : '#cdd7e6';
      if (fy === 1 || m === 1) return lighten(base, 0.4);
      return base;
    },
  },
  fl_carpet: {
    edge: ['#a77bff', '#6a3fc2', '#3a2270'],
    px: (u, _row, _fy, t, x) => {
      const yy = Math.floor(t * 31);
      if (yy === 2 || yy === 26) return '#ffd65c';
      const dx = Math.abs((((Math.floor(u) % 16) + 16) % 16) - 8);
      const dy = Math.abs((yy % 8) - 4) * 2;
      if (dx + dy === 8) return '#9a70ea';
      return (x + yy) % 2 === 0 ? '#8458dc' : '#7c50d4';
    },
  },
  fl_grass: {
    edge: ['#8a5a3a', '#6b4029', '#3a2216'],
    px: (u, row, fy, _t, x) => {
      const h = hash2(x, row * 13 + fy);
      if (fy === 0 && h < 0.5) return '#3f9a52';
      if (h < 0.05) return '#8ed85a';
      if (h < 0.11) return '#46a656';
      if (h > 0.992) return '#fff2b0';
      return row % 2 ? '#58c060' : '#54ba5c';
    },
  },
  fl_neon: {
    edge: ['#55ddf5', '#23334d', '#101522'],
    px: (u, _row, fy) => {
      const m = ((Math.floor(u) % 16) + 16) % 16;
      if (fy === 0) return '#55ddf5';
      if (m === 0) return '#3fb8d8';
      if (fy === 1 || m === 1) return '#1f2c48';
      return '#161f35';
    },
  },
};

/** Floor depth bands (rows of planks/tiles), back → front. */
const FLOOR_TOP = ROOM_FLOOR_ROW * CELL; // 96
const FLOOR_FRONT = ROOM_H * CELL - 4; // last pixel row of walkable floor before the front edge
const BANDS = [0, 3, 7, 12, 18, 25, FLOOR_FRONT - FLOOR_TOP + 1]; // band start offsets from FLOOR_TOP

export function drawRoomBackground(ctx: CanvasRenderingContext2D, wallpaperId: string, floorId: string): void {
  const W = ROOM_W * CELL;
  const H = ROOM_H * CELL;
  const g = new PixGrid(W, H);
  const wall = WALLS[wallpaperId] ?? WALLS.w_plain;
  const floor = FLOORS[floorId] ?? FLOORS.fl_wood;

  // wall
  const trimTop = FLOOR_TOP - 7;
  for (let y = 0; y < trimTop; y++)
    for (let x = 0; x < W; x++) {
      let c = wall.wall(x, y);
      // ceiling shadow
      if (y < 2) c = darken(c, 0.45);
      else if (y < 5) c = darken(c, (y & 1) ^ (x & 1) ? 0.3 : 0.2);
      else if (y < 9 && (x + y) % 2 === 0) c = darken(c, 0.12);
      g.set(x, y, c);
    }
  // baseboard / trim
  const t = wall.trim;
  g.hline(0, trimTop, W, t[0]);
  for (let y = trimTop + 1; y < FLOOR_TOP - 1; y++) g.hline(0, y, W, t[1]);
  g.hline(0, trimTop + 2, W, mixHex(t[1], t[0], 0.4));
  g.hline(0, FLOOR_TOP - 1, W, t[2]);

  // floor with perspective
  const cx = W / 2;
  const depth = FLOOR_FRONT - FLOOR_TOP;
  for (let y = FLOOR_TOP; y <= FLOOR_FRONT; y++) {
    const o = y - FLOOR_TOP;
    const tt = o / depth;
    let row = 0;
    while (row < BANDS.length - 2 && o >= BANDS[row + 1]) row++;
    const fy = o - BANDS[row];
    const scale = 0.72 + 0.28 * tt;
    for (let x = 0; x < W; x++) {
      const u = (x - cx) / scale + 1000;
      let c = floor.px(u, row, fy, tt, x);
      if (o === 0) c = darken(c, 0.35);
      else if (o === 1) c = darken(c, 0.18);
      g.set(x, y, c);
    }
  }
  // front edge (cut-away thickness)
  const fe = floor.edge;
  g.hline(0, FLOOR_FRONT + 1, W, fe[0]);
  g.hline(0, FLOOR_FRONT + 2, W, fe[1]);
  g.hline(0, FLOOR_FRONT + 3, W, fe[2]);

  // side shading (dithered vignette on the wall and floor)
  for (let y = 0; y < FLOOR_FRONT + 1; y++)
    for (let i = 0; i < 8; i++) {
      const amt = i < 2 ? 0.32 : i < 4 ? 0.2 : (i + y) % 2 === 0 ? 0.12 : 0;
      if (!amt) continue;
      for (const x of [i, W - 1 - i]) {
        const c = g.get(x, y);
        if (c) g.set(x, y, darken(c, amt));
      }
    }
  g.draw(ctx, 0, 0);
}

// ---------------------------------------------------------------------------
// Icons (24x24)

const ICON = 24;

function swatchWall(id: string): PixGrid {
  const g = new PixGrid(ICON, ICON);
  const p = WALLS[id] ?? WALLS.w_plain;
  for (let y = 3; y < 19; y++) for (let x = 3; x < 21; x++) g.set(x, y, p.wall(x * 1 + 4, y + 10));
  g.hline(3, 18, 18, p.trim[0]);
  g.hline(3, 19, 18, p.trim[1]);
  g.hline(3, 20, 18, p.trim[2]);
  g.outline(OUT);
  return g;
}

function swatchFloor(id: string): PixGrid {
  const g = new PixGrid(ICON, ICON);
  const p = FLOORS[id] ?? FLOORS.fl_wood;
  // isometric-ish tile: a flat floor patch seen slightly from above
  const bands = [0, 4, 9, 15];
  for (let y = 5; y < 19; y++) {
    const o = y - 5;
    let row = 0;
    while (row < bands.length - 1 && o >= bands[row + 1]) row++;
    const fy = o - bands[row];
    for (let x = 3; x < 21; x++) g.set(x, y, p.px((x - 12) / (0.8 + o * 0.015) + 1000, row, fy, o / 13, x));
  }
  g.hline(3, 19, 18, p.edge[0]);
  g.hline(3, 20, 18, p.edge[2]);
  g.outline(OUT);
  return g;
}

function trailIcon(id: string): PixGrid {
  const g = new PixGrid(ICON, ICON);
  const star = (x: number, y: number, c: string, core: string) => {
    g.set(x, y - 1, c);
    g.set(x, y + 1, c);
    g.set(x - 1, y, c);
    g.set(x + 1, y, c);
    g.set(x, y, core);
  };
  switch (id) {
    case 't_spark':
      star(16, 7, '#ffd65c', '#ffffff');
      g.set(16, 5, '#ffd65c');
      g.set(16, 9, '#ffd65c');
      g.set(14, 7, '#ffd65c');
      g.set(18, 7, '#ffd65c');
      star(8, 14, '#55ddf5', '#ffffff');
      star(15, 17, '#ffd65c', '#fff2b0');
      g.set(5, 8, '#fff2b0');
      g.set(20, 13, '#b4f4ff');
      g.set(10, 20, '#fff2b0');
      g.outline(OUT);
      break;
    case 't_leaf': {
      const leaf = ['..ab', '.abb', 'abbc', 'bbc.', 's...'];
      const pal = { a: LEAF[0], b: LEAF[1], c: LEAF[2], s: LEAF_DEEP };
      g.map(leaf, pal, 13, 3);
      g.map(['.ab', 'abc', 'bc.', 's..'], { a: '#ffd65c', b: '#ff9a3d', c: '#c05a14', s: '#7a4526' }, 5, 10);
      g.map(leaf, pal, 14, 15);
      g.outline(OUT);
      break;
    }
    case 't_bubble':
      for (const [x, y, r] of [
        [14, 8, 4.5],
        [7, 15, 3.2],
        [16, 18, 2.4],
      ] as const)
        ellipse(g, x, y, r, r, (_x, _y, dx, dy) => {
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d > 0.72) return '#b4f4ff';
          if (dx < -0.2 && dy < -0.2 && d > 0.3) return '#ffffff';
          return null;
        });
      g.outline(OUT);
      break;
    case 't_flame':
      g.map(
        [
          '......a.......',
          '.....ab.......',
          '.....abb......',
          '....abbbc.....',
          '...abbbbbc..a.',
          '...abbybbc.ab.',
          '..abbyyybbcbbc',
          '..abyywyybbbbc',
          '..abyywwyybbc.',
          '...abywwybbc..',
          '....bbyyybc...',
          '.....cbbbc....',
        ],
        { a: '#ffd65c', b: '#ff9a3d', c: '#e04a2a', y: '#fff2b0', w: '#ffffff' },
        5,
        6,
      );
      g.outline(OUT);
      break;
    case 't_rainbow': {
      const cols = ['#ff6475', '#ff9a3d', '#ffd65c', '#58e6a5', '#55ddf5', '#a77bff'];
      ellipse(g, 12, 17, 10, 10, (_x, y, dx, dy) => {
        if (y > 16) return null;
        const d = Math.sqrt(dx * dx + dy * dy);
        const i = Math.floor((1 - d) * 10);
        return i >= 0 && i < cols.length ? cols[i] : null;
      });
      // clouds at the ends
      g.map(['.ww.', 'wwww'], { w: '#f2f5fa' }, 1, 15);
      g.map(['.ww.', 'wwww'], { w: '#f2f5fa' }, 19, 15);
      g.outline(OUT);
      break;
    }
    default: {
      // t_none: default dust puffs
      const puff = (x: number, y: number, r: number) =>
        ellipse(g, x, y, r, r, (_x, _y, dx, dy) => (dx + dy < -0.3 ? '#f2f5fa' : dx + dy > 0.6 ? '#9eadc4' : '#c3cfdf'));
      puff(15, 14, 4);
      puff(8, 16, 2.6);
      puff(19, 8, 1.8);
      g.outline(OUT);
    }
  }
  return g;
}

function noneIcon(): PixGrid {
  const g = new PixGrid(ICON, ICON);
  ellipse(g, 12, 12, 7, 7, (_x, _y, dx, dy) => (Math.sqrt(dx * dx + dy * dy) > 0.78 ? '#5b6680' : null));
  for (let i = -4; i <= 4; i++) g.set(12 + i, 12 - i, '#5b6680');
  return g;
}

function charIcon(look: Look, dy = 0): PixGrid {
  const g = new PixGrid(ICON, ICON);
  const src = getCharFrame(look, 'idle', 0);
  const data = ctx2d(src).getImageData(0, 0, src.width, src.height).data;
  for (let y = 0; y < src.height; y++)
    for (let x = 0; x < src.width; x++) {
      const i = (y * src.width + x) * 4;
      if (data[i + 3] < 128) continue;
      g.set(x, y + dy, '#' + [data[i], data[i + 1], data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join(''));
    }
  return g;
}

function furnitureIcon(id: string): PixGrid {
  let src = furnitureGrid(id);
  while (src.w > ICON || src.h > ICON) src = halve(src);
  const g = new PixGrid(ICON, ICON);
  g.blit(src, Math.floor((ICON - src.w) / 2), Math.floor((ICON - src.h) / 2));
  return g;
}

const iconCache = new Map<string, HTMLCanvasElement>();
export function getItemIcon(itemId: string): HTMLCanvasElement {
  let c = iconCache.get(itemId);
  if (c) return c;
  const it = getItem(itemId);
  let g: PixGrid;
  const base: Look = { color: 'c_sky', hat: 'h_none', face: 'f_none', trail: 't_none' };
  switch (it?.slot) {
    case 'color':
      g = charIcon({ ...base, color: itemId }, 1);
      break;
    case 'hat':
      g = itemId === 'h_none' ? noneIcon() : charIcon({ ...base, hat: itemId }, 1);
      break;
    case 'face':
      g = itemId === 'f_none' ? noneIcon() : charIcon({ ...base, color: 'c_snow', face: itemId }, 1);
      break;
    case 'trail':
      g = trailIcon(itemId);
      break;
    case 'wallpaper':
      g = swatchWall(itemId);
      break;
    case 'floor':
      g = swatchFloor(itemId);
      break;
    case 'furniture':
      g = furnitureIcon(itemId);
      break;
    default:
      g = noneIcon();
  }
  c = g.toCanvas();
  iconCache.set(itemId, c);
  return c;
}

export function itemIconURL(itemId: string, scale: number): string {
  return cachedURL(`item|${itemId}|${scale}`, () => scaleCanvas(getItemIcon(itemId), scale));
}

/** Convenience: every item id that has dedicated art (for previews). */
export const FURNITURE_IDS = ITEMS.filter((i) => i.slot === 'furniture').map((i) => i.id);
export const ROOM_PX_W = ROOM_W * CELL;
export const ROOM_PX_H = ROOM_H * CELL;
export const BODY_COLOR_IDS = BODY_COLORS.map((c) => c.id);

/** Draw a room completely (background + placed furniture), mainly for thumbnails. */
export function renderRoom(layout: { wallpaper: string; floor: string; items: { id: string; x: number; y: number; flip?: boolean }[] }, scale = 1): HTMLCanvasElement {
  const c = makeCanvas(ROOM_PX_W, ROOM_PX_H);
  const ctx = ctx2d(c);
  drawRoomBackground(ctx, layout.wallpaper, layout.floor);
  // wall items first, then rugs, then other floor items (left → right)
  const order = (id: string) => {
    const it = getItem(id);
    return it?.layer === 'wall' ? 0 : id === 'r_rug' ? 1 : 2;
  };
  const items = layout.items.slice().sort((a, b) => order(a.id) - order(b.id) || a.y - b.y);
  for (const p of items) {
    const s = getFurnitureSprite(p.id);
    if (p.flip) {
      ctx.save();
      ctx.translate(p.x * CELL + s.width, p.y * CELL);
      ctx.scale(-1, 1);
      ctx.drawImage(s, 0, 0);
      ctx.restore();
    } else ctx.drawImage(s, p.x * CELL, p.y * CELL);
  }
  return scale === 1 ? c : scaleCanvas(c, scale);
}
