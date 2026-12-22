// Dev-only visual check for character / cosmetic / room art.
import { BODY_COLORS, ITEMS, type Look } from '../../shared/cosmetics.ts';
import { CHAR_ANIM_FRAMES, CHAR_ANIM_FPS, getCharFrame, type CharAnim } from '../game/art/character.ts';
import { getItemIcon, getFurnitureSprite, renderRoom, FURNITURE_IDS } from '../game/art/items.ts';
import { getIcon, ALL_ICONS } from '../game/art/icons.ts';
import { scaleCanvas, makeCanvas, ctx2d } from '../game/art/canvas.ts';

const app = document.getElementById('app')!;
const animated: { ctx: CanvasRenderingContext2D; look: Look; anim: CharAnim; s: number }[] = [];

function section(title: string): HTMLDivElement {
  const h = document.createElement('h2');
  h.textContent = title;
  app.appendChild(h);
  const r = document.createElement('div');
  r.className = 'row';
  app.appendChild(r);
  return r;
}
function cell(parent: HTMLElement, el: HTMLElement, label: string) {
  const d = document.createElement('div');
  d.className = 'cell';
  d.appendChild(el);
  const s = document.createElement('span');
  s.textContent = label;
  d.appendChild(s);
  parent.appendChild(d);
}
function animCell(parent: HTMLElement, look: Look, anim: CharAnim, s: number, label: string) {
  const c = makeCanvas(24 * s, 24 * s);
  const ctx = ctx2d(c);
  animated.push({ ctx, look, anim, s });
  cell(parent, c, label);
}

const base: Look = { color: 'c_sky', hat: 'h_none', face: 'f_none', trail: 't_none' };

const params = new URLSearchParams(location.search);
const detail = params.get('detail');
if (detail) {
  // ?detail=anim  or ?detail=hat / face  -> big 8x views for pixel inspection
  const r0 = section('Detail 8x');
  if (detail === 'hat' || detail === 'face') {
    ITEMS.filter((i) => i.slot === detail).forEach((h) => cell(r0, scaleCanvas(getCharFrame({ ...base, [detail]: h.id, color: params.get('c') ?? 'c_sky' }, (params.get('a') as CharAnim) ?? 'idle', Number(params.get('f') ?? 0)), 8), h.id));
  } else {
    const a = detail as CharAnim;
    for (let f = 0; f < CHAR_ANIM_FRAMES[a]; f++) cell(r0, scaleCanvas(getCharFrame({ ...base, color: params.get('c') ?? 'c_sky' }, a, f), 8), a + f);
  }
}

let r = section('Body colours - run');
for (const c of BODY_COLORS) animCell(r, { ...base, color: c.id }, 'run', 3, c.id);

r = section('Animations (animated)');
for (const a of Object.keys(CHAR_ANIM_FRAMES) as CharAnim[]) animCell(r, { ...base, color: 'c_coral' }, a, 5, a);

r = section('Animation frames (static)');
for (const a of Object.keys(CHAR_ANIM_FRAMES) as CharAnim[])
  for (let f = 0; f < CHAR_ANIM_FRAMES[a]; f++) cell(r, scaleCanvas(getCharFrame({ ...base, color: 'c_lemon' }, a, f), 4), `${a}${f}`);

const cols = ['c_sky', 'c_lemon', 'c_mint', 'c_coral', 'c_grape', 'c_snow', 'c_coal', 'c_gold'];
r = section('Hats');
ITEMS.filter((i) => i.slot === 'hat').forEach((h, i) => cell(r, scaleCanvas(getCharFrame({ ...base, hat: h.id, color: cols[i % cols.length] }, 'idle', 0), 4), h.id));
r = section('Hats - win anim (lifted poses)');
ITEMS.filter((i) => i.slot === 'hat').forEach((h, i) => animCell(r, { ...base, hat: h.id, color: cols[(i + 3) % cols.length] }, 'win', 3, h.id));
r = section('Faces');
ITEMS.filter((i) => i.slot === 'face').forEach((h, i) => cell(r, scaleCanvas(getCharFrame({ ...base, face: h.id, color: cols[i % cols.length] }, 'idle', 0), 4), h.id));
r = section('Faces - run');
ITEMS.filter((i) => i.slot === 'face').forEach((h, i) => animCell(r, { ...base, face: h.id, hat: ITEMS.filter((x) => x.slot === 'hat')[i + 1].id, color: cols[(i + 5) % cols.length] }, 'run', 3, h.id));


r = section('UI icons (16px @3x)');
for (const n of ALL_ICONS) cell(r, scaleCanvas(getIcon(n), 3), n);
r = section('UI icons - tints accent / accent2 / text2 (@2x)');
for (const n of ALL_ICONS) {
  const d = document.createElement('div');
  for (const t of ['#55DDF5', '#FFD65C', '#9EADC4']) d.appendChild(scaleCanvas(getIcon(n, t), 2));
  cell(r, d, n);
}

r = section('Item icons (24px @3x)');
for (const it of ITEMS) cell(r, scaleCanvas(getItemIcon(it.id), 3), it.id);

r = section('Furniture (3x)');
for (const id of FURNITURE_IDS) cell(r, scaleCanvas(getFurnitureSprite(id), 3), id);

const walls = ITEMS.filter((i) => i.slot === 'wallpaper').map((i) => i.id);
const floors = ITEMS.filter((i) => i.slot === 'floor').map((i) => i.id);
const furnished = [
  { id: 'r_window', x: 1, y: 1 },
  { id: 'r_poster', x: 5, y: 1 },
  { id: 'r_clock', x: 8, y: 1 },
  { id: 'r_shelfw', x: 10, y: 2 },
  { id: 'r_rug', x: 5, y: 6 },
  { id: 'r_bed', x: 0, y: 5 },
  { id: 'r_plant', x: 3, y: 5 },
  { id: 'r_tv', x: 4, y: 5 },
  { id: 'r_sofa', x: 6, y: 5 },
  { id: 'r_lamp', x: 9, y: 5 },
  { id: 'r_arcade', x: 12, y: 4 },
  { id: 'r_cake', x: 10, y: 6 },
  { id: 'r_trophy', x: 11, y: 5 },
];
const furnished2 = [
  { id: 'r_shelf', x: 0, y: 4 },
  { id: 'r_desk', x: 2, y: 5 },
  { id: 'r_chair', x: 4, y: 5 },
  { id: 'r_tank', x: 6, y: 5 },
  { id: 'r_window', x: 9, y: 1 },
  { id: 'r_lamp', x: 12, y: 5 },
  { id: 'r_plant', x: 13, y: 5 },
];
r = section('Rooms (2x) - every wallpaper x floor');
walls.forEach((w, wi) =>
  floors.forEach((f, fi) => cell(r, renderRoom({ wallpaper: w, floor: f, items: (wi + fi) % 2 ? furnished2 : furnished }, 2), w + ' / ' + f)),
);

let t0 = performance.now();
function tick(t: number) {
  for (const a of animated) {
    const f = Math.floor(((t - t0) / 1000) * CHAR_ANIM_FPS[a.anim]);
    a.ctx.clearRect(0, 0, 24 * a.s, 24 * a.s);
    a.ctx.imageSmoothingEnabled = false;
    a.ctx.drawImage(getCharFrame(a.look, a.anim, f), 0, 0, 24 * a.s, 24 * a.s);
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
