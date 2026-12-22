// The BLOCK RUSH racer: a chunky rounded block creature, generated in code.
// Every frame is 24x24, facing right, feet on the bottom row, centred on x=12.

import { colorOf, type Look } from '../../../shared/cosmetics.ts';
import { PixGrid, cachedURL, darken, lighten, mixHex, scaleCanvas } from './canvas.ts';

export const CHAR_W = 24;
export const CHAR_H = 24;

export type CharAnim = 'idle' | 'run' | 'jump' | 'fall' | 'dead' | 'win';

export const CHAR_ANIM_FRAMES: Record<CharAnim, number> = { idle: 4, run: 6, jump: 2, fall: 2, dead: 1, win: 4 };
export const CHAR_ANIM_FPS: Record<CharAnim, number> = { idle: 4, run: 14, jump: 10, fall: 10, dead: 1, win: 9 };

/** Shared dark navy used for eyes and accessory outlines. */
export const INK = '#101522';
const ACC_OUTLINE = '#161c2d';

// ---------------------------------------------------------------------------
// Poses

type Eyes = 'open' | 'up' | 'squint' | 'x' | 'happy' | 'blink' | 'focus';
type Mouth = 'none' | 'smile' | 'o' | 'open' | 'wavy' | 'grit';
interface Limb {
  x: number; // relative to body (x0 for back arm/leg, right edge for front arm)
  y: number;
}
interface Pose {
  w: number;
  h: number;
  lift: number; // body bottom raised by this many px
  legB: { dx: number; up: number };
  legF: { dx: number; up: number };
  armB: Limb | 'up' | 'none';
  armF: Limb | 'up' | 'none';
  eyes: Eyes;
  mouth: Mouth;
  eyeDx?: number;
}

const SIDE: Limb = { x: 0, y: 0 };
const P = (p: Partial<Pose>): Pose => ({
  w: 12,
  h: 13,
  lift: 0,
  legB: { dx: 0, up: 0 },
  legF: { dx: 0, up: 0 },
  armB: SIDE,
  armF: SIDE,
  eyes: 'open',
  mouth: 'none',
  ...p,
});

const POSES: Record<CharAnim, Pose[]> = {
  idle: [
    P({}),
    P({}),
    P({ h: 12, armB: { x: 0, y: 1 }, armF: { x: 0, y: 1 } }),
    P({ h: 12, armB: { x: 0, y: 1 }, armF: { x: 0, y: 1 } }),
  ],
  run: [
    // contact: legs spread, body squashed
    P({ h: 12, legB: { dx: -2, up: 0 }, legF: { dx: 2, up: 0 }, armB: { x: 0, y: 1 }, armF: { x: 0, y: -1 }, eyes: 'focus', eyeDx: 1 }),
    // push off, body rises
    P({ lift: 1, legB: { dx: -2, up: 1 }, legF: { dx: 1, up: 0 }, armB: { x: 1, y: 0 }, armF: { x: 1, y: 0 }, eyes: 'focus', eyeDx: 1 }),
    // passing
    P({ lift: 1, legB: { dx: 0, up: 1 }, legF: { dx: -1, up: 0 }, armB: { x: 0, y: -1 }, armF: { x: 0, y: 1 }, eyes: 'focus', eyeDx: 1 }),
    // contact (other leg forward)
    P({ h: 12, legB: { dx: 2, up: 0 }, legF: { dx: -2, up: 0 }, armB: { x: 0, y: -1 }, armF: { x: 0, y: 1 }, eyes: 'focus', eyeDx: 1 }),
    P({ lift: 1, legB: { dx: 1, up: 0 }, legF: { dx: -2, up: 1 }, armB: { x: 1, y: 0 }, armF: { x: 1, y: 0 }, eyes: 'focus', eyeDx: 1 }),
    P({ lift: 1, legB: { dx: -1, up: 0 }, legF: { dx: 0, up: 1 }, armB: { x: 0, y: 1 }, armF: { x: 0, y: -1 }, eyes: 'focus', eyeDx: 1 }),
  ],
  jump: [
    P({ w: 10, h: 14, legB: { dx: 0, up: 0 }, legF: { dx: 0, up: 0 }, armB: { x: 0, y: 3 }, armF: { x: 0, y: 3 }, eyes: 'up', mouth: 'o' }),
    P({ w: 12, h: 14, legB: { dx: -1, up: 1 }, legF: { dx: 1, up: 1 }, armB: { x: 0, y: 2 }, armF: { x: 0, y: 2 }, eyes: 'up', mouth: 'smile' }),
  ],
  fall: [
    P({ w: 12, h: 13, legB: { dx: -1, up: 0 }, legF: { dx: 1, up: 0 }, armB: 'up', armF: 'up', eyes: 'squint', mouth: 'o' }),
    P({ w: 12, h: 13, legB: { dx: -1, up: 1 }, legF: { dx: 1, up: 1 }, armB: { x: 0, y: -1 }, armF: 'up', eyes: 'squint', mouth: 'o' }),
  ],
  dead: [P({ w: 14, h: 11, legB: { dx: -2, up: 1 }, legF: { dx: 2, up: 1 }, armB: { x: 0, y: 2 }, armF: { x: 0, y: 2 }, eyes: 'x', mouth: 'wavy' })],
  win: [
    P({ w: 14, h: 11, armB: { x: 0, y: 1 }, armF: { x: 0, y: 1 }, eyes: 'happy', mouth: 'open' }),
    P({ w: 10, h: 14, lift: 0, legB: { dx: -1, up: 1 }, legF: { dx: 1, up: 1 }, armB: 'up', armF: 'up', eyes: 'happy', mouth: 'open' }),
    P({ w: 12, h: 13, lift: 1, legB: { dx: -1, up: 1 }, legF: { dx: 1, up: 1 }, armB: 'up', armF: 'up', eyes: 'happy', mouth: 'open' }),
    P({ w: 12, h: 13, lift: 0, legB: { dx: 0, up: 0 }, legF: { dx: 0, up: 0 }, armB: 'up', armF: 'up', eyes: 'happy', mouth: 'open' }),
  ],
};

// ---------------------------------------------------------------------------
// Palettes

export interface BodyPal {
  base: string;
  light: string;
  dark: string;
  spec: string;
  shade: string; // between base and dark
  outline: string;
  foot: string;
}

const palCache = new Map<string, BodyPal>();
export function bodyPalette(colorId: string): BodyPal {
  let p = palCache.get(colorId);
  if (!p) {
    const c = colorOf(colorId);
    p = {
      base: c.base,
      light: c.light,
      dark: c.dark,
      spec: lighten(c.light, 0.6),
      shade: mixHex(c.base, c.dark, 0.5),
      outline: darken(mixHex(c.dark, '#1b2235', 0.35), 0.62),
      foot: darken(c.dark, 0.45),
    };
    palCache.set(colorId, p);
  }
  return p;
}

// ---------------------------------------------------------------------------
// Accessories (pixel maps). Coordinates are relative to a 12-wide body:
// hats → (x0 + dx, y0 + dy); face items → (left-eye x + dx, eye top y + dy).

interface Overlay {
  rows: string[];
  pal: Record<string, string>;
  dx: number;
  dy: number;
  /** auto outline colour; null = none. */
  outline?: string | null;
  /** merge into the body silhouette (shares the body outline) */
  under?: boolean;
}

const HATS: Record<string, Overlay> = {
  h_cap: {
    dx: -1,
    dy: -3,
    pal: { H: '#ff9aa2', B: '#e8434f', D: '#a8283f', S: '#7c1d30', W: '#f2f5fa', w: '#c3cfdf', b: '#ff6a75' },
    rows: [
      '.....bb..........',
      '...HHBBBBB.......',
      '..HBBBBBBWWB.....',
      '.HBBBBBBBWwBB....',
      '.DDDDDDDDDDDDSSS.',
    ],
  },
  h_beanie: {
    dx: 0,
    dy: -6,
    pal: { H: '#ffe08a', B: '#f2b134', D: '#c07a16', R: '#e0962a', r: '#a8661a', P: '#f2f5fa', q: '#b9c6da' },
    rows: [
      '.....PP.....',
      '....PPPq....',
      '...HHBBBD...',
      '..HBBBBBBD..',
      '.HBBBBBBBBD.',
      'RrRrRrRrRrRr',
      'rRrRrRrRrRrR',
    ],
  },
  h_band: {
    dx: -4,
    dy: 1,
    outline: null,
    pal: { W: '#f2f5fa', w: '#c3cfdf', R: '#ff6475', r: '#b8304a', K: '#d63e55', k: '#161c2d', T: '#ff6475', t: '#b8304a' },
    rows: [
      '..kk.WWWWWWWWWW.',
      '.kKKRRRRRRRRRRRRk',
      'kTkkrrrrrrrrrrrrk',
      'kTtk............',
      'kTk.............',
      '.k..............',
    ],
  },

  h_party: {
    dx: 2,
    dy: -6,
    pal: { P: '#fff2b0', p: '#ffd65c', Y: '#ffd65c', y: '#e0a82e', B: '#55ddf5', b: '#2a8fb8', W: '#ffffff' },
    rows: [
      '...WP...',
      '...pp...',
      '...BYb..',
      '..YYyb..',
      '..BBBYy.',
      '.YYYbbBb',
      '.BBYYYyy',
    ],
  },
  h_cat: {
    dx: 0,
    dy: -4,
    under: true,
    pal: {},
    rows: [
      '.l........l.',
      '.lb......db.',
      '.lpb....dpb.',
      '.lppb..dppb.',
      '..bb....bb..',
    ],
  },
  h_bunny: {
    dx: 1,
    dy: -6,
    under: true,
    pal: { W: '#f2f5fa', w: '#c3cfdf', p: '#ffb3c6', q: '#ff8fa8' },
    rows: [
      '.........',
      '.WW...WW.',
      'WWpw.WpqW',
      'WWpw.WpqW',
      'WWpw.Wpqw',
      '.Wpw..Wqw',
      '.Ww...Ww.',
    ],
  },
  h_helmet: {
    dx: -1,
    dy: -3,
    pal: { H: '#ffffff', B: '#e8eef7', D: '#9aa8bf', S: '#ff6475', s: '#b8304a', G: '#55ddf5', g: '#b4f4ff', K: '#2b3247' },
    rows: [
      '....HHHHHH....',
      '..HHBBBBBBBB..',
      '.HBSSSSSSSSBB.',
      '.BBsssssssBBgG',
      '.BBBBBBBBBBBGG',
      '.DDDDDDDDDDDGK',
      '.DD...........',
    ],
  },

  h_tophat: {
    dx: 1,
    dy: -7,
    pal: { H: '#5b6680', K: '#2b3247', k: '#1e2333', R: '#ff6475', r: '#b8304a', B: '#3a4560', b: '#1e2333' },
    rows: [
      '..HKKKk...',
      '..HKKKk...',
      '..HKKKk...',
      '..RRRRr...',
      '..HKKKk...',
      'BBBBBBBBbb',
      '.bbbbbbbb.',
    ],
  },
  h_wizard: {
    dx: -2,
    dy: -7,
    pal: { P: '#a77bff', H: '#d9c4ff', D: '#6a3fc2', Y: '#ffd65c', T: '#ffd65c', B: '#7c4fe0', b: '#4a2a96' },
    rows: [
      'TT..............',
      '.HPP............',
      '..HPPD..........',
      '...HPPPD........',
      '...HPYPPD.......',
      '..HPPPPPPD......',
      'BBBBBBBBBBBBBb..',
      '.bbbbbbbbbbbb...',
    ],
  },
  h_horns: {
    dx: -1,
    dy: -3,
    pal: { H: '#fff6e0', B: '#e8d6b0', D: '#a8916a' },
    rows: [
      'H...........H.',
      'BH.........HB.',
      'BBH.......HBD.',
      '.DBB.....BBD..',
    ],
  },

  h_halo: {
    dx: 0,
    dy: -6,
    outline: null,
    pal: { W: '#fffbe0', Y: '#ffd65c', y: '#c98f2a', g: '#fff0a6' },
    rows: [
      '...WWYYYY...',
      '.WY......Yy.',
      '..yyyyyyyy..',
    ],
  },
  h_crown: {
    dx: 1,
    dy: -5,
    pal: { W: '#fffbe0', Y: '#ffd65c', y: '#e0a82e', D: '#a8771a', R: '#ff6475', B: '#55ddf5' },
    rows: [
      'W...W....W',
      'Y..WYY..YY',
      'YY.YRY.YYy',
      'YYYYYYYYYy',
      'yByyRyyByD',
    ],
  },
};

const FACES: Record<string, Overlay> = {
  f_blush: {
    dx: -3,
    dy: 3,
    outline: null,
    pal: { p: '#ff8fa3', P: '#ffb3c0' },
    rows: ['Pp.......Pp'],
  },
  f_glasses: {
    dx: -1,
    dy: -1,
    outline: null,
    pal: { F: '#6b3a22', f: '#b0703a', k: '#6b3a22' },
    rows: [
      '.ff..ff.',
      'F..FF..F',
      'F..kk..F',
      'F..FF..F',
      '.FF..FF.',
    ],
  },

  f_band: {
    dx: -3,
    dy: 3,
    outline: null,
    pal: { T: '#f7d2a6', t: '#d99a6c', e: '#b57a4e' },
    rows: [
      '..Te',
      '.TtT',
      'TtT.',
      'eT..',
    ],
  },

  f_shades: {
    dx: -4,
    dy: 0,
    outline: null,
    pal: { K: '#141a2b', G: '#4a5468', W: '#9eadc4', k: '#2b3247' },
    rows: [
      'kkkKKKKKKKKK',
      '...KWGKKWGK.',
      '...KGGK.KGGK',
      '....KK...KK.',
    ],
  },
  f_mask: {
    dx: -8,
    dy: 3,
    outline: null,
    pal: { N: '#2b3247', n: '#1e2333', H: '#4a5468', T: '#3a4560', k: '#101522' },
    rows: [
      '....HHHHHHHHHHHH',
      '..k.NNNNNNNNNNNN',
      '.kTkNNnNNNNNnNNn',
      'kTTkNNNNNNNNNNNn',
      'kTk.nnnnnnnnnnnn',
      '.k..............',
    ],
  },

  f_mustache: {
    dx: -1,
    dy: 4,
    outline: null,
    pal: { M: '#5a3420', m: '#8a5530' },
    rows: [
      '..mMMm..',
      'MMMMMMMM',
      'M......M',
    ],
  },
  f_visor: {
    dx: -5,
    dy: -1,
    pal: { K: '#2b3247', C: '#55ddf5', c: '#2a8fb8', W: '#e8feff', S: '#b4f4ff' },
    rows: [
      'KKKKKKKKKKKKK',
      '.KSSSSSSSSSCK',
      '.KCCCWWCCWWCK',
      '.KcccccccccCK',
      '..KKKKKKKKKK.',
    ],
  },
  f_star: {
    dx: -3,
    dy: 4,
    pal: { Y: '#ffd65c', y: '#e0a82e', W: '#fff6c8', P: '#ff7ad1' },
    rows: ['..W..', '.WYY.', 'WYYYy', '.YYy.', '.Y.y.'],
  },

};

// ---------------------------------------------------------------------------
// Rendering

function bodyMask(x0: number, y0: number, w: number, h: number) {
  return (x: number, y: number): boolean => {
    const r = y - y0;
    if (r < 0 || r >= h) return false;
    const inset = r === 0 ? 2 : r === 1 || r === h - 1 ? 1 : 0;
    return x >= x0 + inset && x < x0 + w - inset;
  };
}

function paintLimb(g: PixGrid, pal: BodyPal, x: number, y: number, w: number, h: number) {
  g.rect(x, y, w, h, pal.base);
  g.hline(x, y + h - 1, w, pal.shade);
  g.set(x, y, pal.light);
}

interface Anchor {
  x0: number;
  y0: number;
  w: number;
  h: number;
  ex: number; // left eye x
  ey: number; // eye top y
}

function overlayToGrid(o: Overlay, body: BodyPal): PixGrid {
  const w = Math.max(...o.rows.map((r) => r.length));
  const pal: Record<string, string> = { b: body.base, l: body.light, d: body.dark, p: '#ffb3c6', ...o.pal };
  const g = new PixGrid(w + 2, o.rows.length + 2);
  g.map(o.rows, pal, 1, 1);
  if (o.outline !== null && !o.under) g.outline(o.outline ?? ACC_OUTLINE);
  return g;
}

function renderFrame(look: Look, anim: CharAnim, frame: number): HTMLCanvasElement {
  const poses = POSES[anim];
  const pose = poses[((frame % poses.length) + poses.length) % poses.length];
  const pal = bodyPalette(look.color);
  const g = new PixGrid(CHAR_W, CHAR_H);

  const { w, h } = pose;
  const bottom = CHAR_H - 3 - pose.lift; // last body row
  const y0 = bottom - h + 1;
  const x0 = 12 - Math.floor(w / 2);
  const inBody = bodyMask(x0, y0, w, h);
  const shift = Math.floor((w - 12) / 2);
  const eyeY = y0 + Math.floor((h - 1) / 3) + (pose.eyes === 'up' ? -1 : 0);
  const ex = x0 + w - 8 + (pose.eyeDx ?? 0);
  const A: Anchor = { x0, y0, w, h, ex, ey: eyeY };

  // legs (2px wide, 2 rows: leg + shoe). A lifted foot is tucked right under the body.
  const legs = [
    { bx: x0 + 2 + pose.legB.dx, up: pose.legB.up },
    { bx: x0 + w - 5 + pose.legF.dx, up: pose.legF.up },
  ];
  for (const L of legs) {
    const top = bottom + 1;
    if (L.up >= 1) {
      g.rect(L.bx, top, 3, 1, pal.foot);
      g.set(L.bx, top, pal.dark);
    } else {
      g.rect(L.bx, top, 2, 1, pal.dark);
      g.rect(L.bx, top + 1, 3, 1, pal.foot);
    }
  }

  // arms
  const arm = (a: Limb | 'up' | 'none', front: boolean) => {
    if (a === 'none') return;
    if (a === 'up') {
      // raised diagonally outward: shoulder -> hand
      const dir = front ? 1 : -1;
      const sx = front ? x0 + w - 1 : x0;
      const pts: [number, number][] = [
        [sx + dir, y0 + 4],
        [sx + dir, y0 + 3],
        [sx + dir * 2, y0 + 3],
        [sx + dir * 2, y0 + 2],
        [sx + dir * 3, y0 + 2],
        [sx + dir * 2, y0 + 1],
        [sx + dir * 3, y0 + 1],
      ];
      for (const [x, y] of pts) g.set(x, y, pal.base);
      g.set(sx + dir * 3, y0 + 1, pal.light);
      g.set(sx + dir, y0 + 4, pal.shade);
      return;
    }
    const ax = front ? x0 + w - Math.max(0, a.x) : x0 - 2 + Math.max(0, a.x);
    const ay = y0 + Math.min(h - 4, 6) + a.y;
    paintLimb(g, pal, ax, ay, 2, 2);
  };
  arm(pose.armB, false);
  arm(pose.armF, true);

  // under-hats (ears that share the body silhouette)
  const hat = HATS[look.hat];
  if (hat?.under) {
    const hp: Record<string, string> = { b: pal.base, l: pal.light, d: pal.shade, p: '#ffb3c6', ...hat.pal };
    g.map(hat.rows, hp, x0 + hat.dx + shift, y0 + hat.dy);
  }

  // body with shading: light from top-left
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++) {
      if (!inBody(x, y)) continue;
      let c = pal.base;
      const top = !inBody(x, y - 1);
      const left = !inBody(x - 1, y);
      const right = !inBody(x + 1, y);
      const below1 = inBody(x, y + 1);
      const below2 = inBody(x, y + 2);
      if (!below1) c = pal.dark;
      else if (!below2) c = pal.shade;
      else if (right) c = pal.shade;
      else if (top || left) c = pal.light;
      if (right && !below1) c = pal.dark;
      g.set(x, y, c);
    }
  // right edge darker under the shoulder
  for (let y = y0 + 3; y < y0 + h - 1; y++) if (inBody(x0 + w - 1, y)) g.set(x0 + w - 1, y, pal.dark);
  // specular sparkle
  g.set(x0 + 2, y0 + 1, pal.spec);
  g.set(x0 + 3, y0 + 1, pal.spec);
  g.set(x0 + 1, y0 + 2, pal.spec);

  g.outline(pal.outline);

  // face
  drawEyes(g, A, pose.eyes, pal);
  drawMouth(g, A, pose.mouth, pal);

  const face = FACES[look.face];
  if (face) {
    const fg = overlayToGrid(face, pal);
    g.blit(fg, A.ex + face.dx - 1, A.ey + face.dy - 1);
  }
  if (hat && !hat.under) {
    const hg = overlayToGrid(hat, pal);
    g.blit(hg, x0 + hat.dx + shift - 1, y0 + hat.dy - 1);
  }
  return g.toCanvas();
}

function drawEyes(g: PixGrid, a: Anchor, e: Eyes, pal: BodyPal) {
  const { ex, ey } = a;
  const R = ex + 4;
  const ink = INK;
  const glint = '#ffffff';
  switch (e) {
    case 'open':
    case 'up':
    case 'focus':
      for (const x of [ex, R]) {
        g.rect(x, ey, 2, 3, ink);
        g.set(x, ey, glint);
      }
      if (e === 'focus') {
        // determined brow: shade over the top of each eye
        g.hline(ex, ey - 1, 2, pal.dark);
        g.hline(R, ey - 1, 2, pal.dark);
      }
      break;
    case 'blink':
      g.hline(ex, ey + 2, 2, ink);
      g.hline(R, ey + 2, 2, ink);
      break;
    case 'squint':
      // > <
      g.set(ex - 1, ey, ink);
      g.set(ex, ey + 1, ink);
      g.set(ex + 1, ey + 1, ink);
      g.set(ex - 1, ey + 2, ink);
      g.set(R + 2, ey, ink);
      g.set(R + 1, ey + 1, ink);
      g.set(R, ey + 1, ink);
      g.set(R + 2, ey + 2, ink);
      break;
    case 'x':
      for (const x of [ex - 1, R]) {
        g.set(x, ey, ink);
        g.set(x + 2, ey, ink);
        g.set(x + 1, ey + 1, ink);
        g.set(x, ey + 2, ink);
        g.set(x + 2, ey + 2, ink);
      }
      break;
    case 'happy':
      for (const x of [ex - 1, R]) {
        g.set(x + 1, ey, ink);
        g.set(x, ey + 1, ink);
        g.set(x + 2, ey + 1, ink);
      }
      break;
  }
}

function drawMouth(g: PixGrid, a: Anchor, m: Mouth, pal: BodyPal) {
  const { ex, ey } = a;
  const y = ey + 4;
  const ink = INK;
  switch (m) {
    case 'smile':
      g.set(ex + 1, y, ink);
      g.hline(ex + 2, y + 1, 2, ink);
      g.set(ex + 4, y, ink);
      break;
    case 'o':
      g.hline(ex + 2, y, 2, ink);
      g.hline(ex + 2, y + 1, 2, ink);
      break;
    case 'open':
      g.hline(ex + 1, y, 4, ink);
      g.set(ex + 1, y + 1, ink);
      g.hline(ex + 2, y + 1, 2, '#ff6475');
      g.set(ex + 4, y + 1, ink);
      g.hline(ex + 2, y + 2, 2, ink);
      break;
    case 'wavy':
      g.set(ex + 1, y + 1, ink);
      g.set(ex + 2, y, ink);
      g.set(ex + 3, y + 1, ink);
      g.set(ex + 4, y, ink);
      break;
    case 'grit':
      g.hline(ex + 1, y, 4, ink);
      g.hline(ex + 2, y, 2, pal.spec);
      break;
    case 'none':
      break;
  }
}

// ---------------------------------------------------------------------------
// Public API

function lookKey(l: Look): string {
  return `${l.color}|${l.hat}|${l.face}`;
}

const frameCache = new Map<string, HTMLCanvasElement>();

export function getCharFrame(look: Look, anim: CharAnim, frame: number): HTMLCanvasElement {
  const n = CHAR_ANIM_FRAMES[anim] ?? 1;
  const f = ((Math.floor(frame) % n) + n) % n;
  const key = `${lookKey(look)}|${anim}|${f}`;
  let c = frameCache.get(key);
  if (!c) {
    c = renderFrame(look, anim, f);
    frameCache.set(key, c);
  }
  return c;
}

export function renderPortrait(look: Look, scale: number, anim: CharAnim = 'idle', frame = 0): HTMLCanvasElement {
  return scaleCanvas(getCharFrame(look, anim, frame), scale);
}

export function portraitURL(look: Look, scale: number): string {
  return cachedURL(`portrait|${lookKey(look)}|${scale}`, () => renderPortrait(look, scale));
}

/** Hat/face overlay ids that have art (for previews / validation). */
export const HAT_IDS = Object.keys(HATS);
export const FACE_IDS = Object.keys(FACES);
