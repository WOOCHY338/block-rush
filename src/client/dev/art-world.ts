// Dev preview for world art: sample level per theme over the animated parallax background.
import { T, THEMES, type ThemeId } from '../../shared/tiles.ts';
import { moverPos, type Mover } from '../../shared/map.ts';
import {
  getTileSprite,
  computeMask,
  getCheckpointSprite,
  getFinishSprite,
  getPadSprite,
  drawMover,
  drawBackground,
  themeInfo,
  drawSprite16,
} from '../game/art/world.ts';

const W = 64;
const H = 17;
const tiles = new Uint8Array(W * H);
const set = (x: number, y: number, t: number) => {
  if (x >= 0 && x < W && y >= 0 && y < H) tiles[y * W + x] = t;
};
const get = (x: number, y: number) => (x < 0 || x >= W || y < 0 || y >= H ? 0 : tiles[y * W + x]);

// ground with holes
for (let x = 0; x < W; x++) {
  if ((x >= 18 && x <= 20) || (x >= 40 && x <= 41)) continue;
  for (let y = 14; y < H; y++) set(x, y, T.GROUND);
}
// steps
for (let i = 0; i < 3; i++) for (let y = 13 - i; y < 14; y++) set(8 + i, y, T.GROUND);
set(11, 12, T.GROUND); set(11, 13, T.GROUND);
// overhang mass with spikes underneath
for (let x = 24; x <= 30; x++) for (let y = 6; y <= 8; y++) set(x, y, T.GROUND);
for (let x = 25; x <= 28; x++) set(x, 9, T.SPIKE_DOWN);
// floating blocks
set(12, 8, T.BLOCK); set(13, 8, T.BLOCK); set(14, 8, T.BLOCK);
set(34, 12, T.BLOCK); set(35, 12, T.BLOCK); set(34, 13, T.BLOCK); set(35, 13, T.BLOCK);
set(16, 5, T.BLOCK);
// single floating ground
set(4, 8, T.GROUND); set(5, 8, T.GROUND);
// spikes up
set(31, 13, T.SPIKE_UP); set(32, 13, T.SPIKE_UP); set(33, 13, T.SPIKE_UP);
// wall with side spikes
for (let y = 8; y <= 13; y++) set(56, y, T.GROUND);
set(55, 10, T.SPIKE_LEFT); set(55, 11, T.SPIKE_LEFT);
set(57, 10, T.SPIKE_RIGHT); set(57, 11, T.SPIKE_RIGHT);
// platforms
for (let x = 44; x <= 48; x++) set(x, 10, T.PLATFORM);
set(52, 7, T.PLATFORM);
for (let x = 36; x <= 38; x++) set(x, 9, T.PLATFORM);
// gimmicks & markers
set(22, 13, T.JUMP_PAD);
set(3, 13, T.START);
set(38, 13, T.CHECKPOINT);
set(50, 13, T.CHECKPOINT); // drawn active
for (let y = 8; y <= 13; y++) set(61, y, T.FINISH);
// decos
const decos = [T.DECO_GRASS, T.DECO_FLOWER, T.DECO_ROCK, T.DECO_SIGN, T.DECO_BUSH, T.DECO_MUSHROOM, T.DECO_LAMP, T.DECO_CRYSTAL];
decos.forEach((d, i) => set(i < 4 ? 4 + i : 21 + i, 13, d));
set(26, 5, T.DECO_GRASS); set(28, 5, T.DECO_FLOWER); set(45, 9, T.DECO_GRASS);
set(5, 7, T.DECO_MUSHROOM);
set(13, 7, T.DECO_LAMP);

const movers: Mover[] = [
  { x: 17, y: 11, w: 3, axis: 'x', dist: 3, speed: 2 },
  { x: 40, y: 6, w: 2, axis: 'y', dist: 5, speed: 2 },
];

const hash = (x: number, y: number) => {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) & 255;
};

let theme: ThemeId = (new URLSearchParams(location.search).get('theme') as ThemeId) || 'meadow';
let auto = true;
let camX = 0;
let freeze = false;

const bar = document.getElementById('bar')!;
const buttons: HTMLButtonElement[] = [];
for (const th of THEMES) {
  const b = document.createElement('button');
  b.textContent = th;
  b.onclick = () => {
    theme = th;
    buttons.forEach((x) => x.classList.toggle('on', x.textContent === th));
    drawAtlas();
  };
  if (th === theme) b.classList.add('on');
  buttons.push(b);
  bar.appendChild(b);
}
const autoBtn = document.createElement('button');
autoBtn.textContent = 'auto-scroll';
autoBtn.classList.add('on');
autoBtn.onclick = () => {
  auto = !auto;
  autoBtn.classList.toggle('on', auto);
};
bar.appendChild(autoBtn);
const frzBtn = document.createElement('button');
frzBtn.textContent = 'freeze t';
frzBtn.onclick = () => {
  freeze = !freeze;
  frzBtn.classList.toggle('on', freeze);
};
bar.appendChild(frzBtn);
let zoom = 2;
const zBtn = document.createElement('button');
zBtn.textContent = 'zoom 2x/4x';
zBtn.onclick = () => {
  zoom = zoom === 2 ? 4 : 2;
  zBtn.classList.toggle('on', zoom === 4);
  view.style.width = 480 * zoom + 'px';
  view.style.height = 270 * zoom + 'px';
  drawAtlas();
};
bar.appendChild(zBtn);
(window as unknown as { setCam: (x: number) => void }).setCam = (x: number) => { auto = false; camX = x; };
window.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight') camX += 16;
  if (e.key === 'ArrowLeft') camX -= 16;
});

const view = document.getElementById('view') as HTMLCanvasElement;
const ctx = view.getContext('2d')!;
ctx.imageSmoothingEnabled = false;
const VW = view.width;
const VH = view.height;
const perf = document.getElementById('perf')!;
let acc = 0;
let n = 0;
const t0 = performance.now();
let frozenT = 0;

function frame(now: number) {
  const t = freeze ? frozenT : (now - t0) / 1000;
  if (!freeze) frozenT = t;
  if (auto) camX = ((Math.sin(t * 0.12 - Math.PI / 2) + 1) / 2) * (W * 16 - VW);
  const cx = Math.round(Math.max(0, Math.min(W * 16 - VW, camX)));
  const camY = Math.round(H * 16 - VH + Math.sin(t * 0.35) * 6);
  const s = performance.now();
  drawBackground(ctx, theme, cx, camY, VW, VH, t);
  const fr = Math.floor(t * 8);
  const padSq = Math.max(0, 1 - (t % 1.5) * 3);
  let blits = 0;
  for (let ty = 0; ty < H; ty++)
    for (let tx = Math.floor(cx / 16); tx <= Math.floor((cx + VW) / 16); tx++) {
      const id = get(tx, ty);
      if (!id) continue;
      let spr: HTMLCanvasElement | null;
      if (id === T.CHECKPOINT) spr = getCheckpointSprite(theme, tx === 50, fr);
      else if (id === T.FINISH) spr = getFinishSprite(fr);
      else if (id === T.JUMP_PAD) spr = getPadSprite(theme, padSq);
      else spr = getTileSprite(theme, id, computeMask(get, W, H, tx, ty), hash(tx, ty));
      if (!spr) continue;
      drawSprite16(ctx, spr, tx * 16 - cx, ty * 16 - camY + 16 - spr.height);
      blits++;
    }
  for (const m of movers) {
    const p = moverPos(m, t * 60);
    drawMover(ctx, theme, Math.round(p.x) - cx, Math.round(p.y) - camY, m.w);
  }
  const e = performance.now() - s;
  acc += e;
  n++;
  if (n === 60) {
    perf.textContent = `${theme} — bg+${blits} tiles: ${(acc / n).toFixed(2)} ms/frame  accent ${themeInfo(theme).accent}`;
    acc = 0;
    n = 0;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Atlas: every ground/block mask, platform caps, spikes, decos, markers, pads
const atlas = document.getElementById('atlas') as HTMLCanvasElement;
function drawAtlas() {
  const S = zoom === 4 ? 6 : 3;
  const cols = 18;
  const rows = 7;
  atlas.width = cols * 18 + 2;
  atlas.height = rows * 18 + 2;
  atlas.style.width = atlas.width * S + 'px';
  atlas.style.height = atlas.height * S + 'px';
  const a = atlas.getContext('2d')!;
  a.imageSmoothingEnabled = false;
  a.fillStyle = themeInfo(theme).sky;
  a.fillRect(0, 0, atlas.width, atlas.height);
  const put = (c: HTMLCanvasElement | null, col: number, row: number) => {
    if (c) a.drawImage(c, 2 + col * 18, 2 + row * 18 + 16 - c.height);
  };
  for (let m = 0; m < 16; m++) {
    put(getTileSprite(theme, T.GROUND, m, m * 3), m, 0);
    put(getTileSprite(theme, T.BLOCK, m, m), m, 1);
  }
  [0, 2, 8, 10].forEach((m, i) => put(getTileSprite(theme, T.PLATFORM, m, i), i, 2));
  [T.SPIKE_UP, T.SPIKE_DOWN, T.SPIKE_LEFT, T.SPIKE_RIGHT].forEach((id, i) => put(getTileSprite(theme, id, 0, 0), 5 + i, 2));
  put(getTileSprite(theme, T.START, 0, 0), 10, 2);
  put(getTileSprite(theme, T.CHECKPOINT, 0, 0), 11, 2);
  for (let f = 0; f < 4; f++) put(getCheckpointSprite(theme, true, f), 12 + f, 2);
  decos.forEach((d, i) => put(getTileSprite(theme, d, 0, 0), i, 3));
  for (let q = 0; q <= 4; q++) put(getPadSprite(theme, q / 4), 9 + q, 3);
  for (let f = 0; f < 8; f++) put(getFinishSprite(f), f, 4);
  // a 4x3 ground chunk to check seams
  const chunk = (x0: number, y0: number, id: number) => {
    const g = (x: number, y: number) => (x >= 0 && x < 4 && y >= 0 && y < 3 ? id : 0);
    for (let y = 0; y < 3; y++)
      for (let x = 0; x < 4; x++) {
        const c = getTileSprite(theme, id, computeMask(g, 99, 99, x, y), hash(x, y));
        if (c) a.drawImage(c, 2 + x0 * 18 + x * 16, 2 + y0 * 18 + y * 16);
      }
  };
  chunk(9, 4, T.GROUND);
  chunk(13, 4, T.BLOCK);
  const mv = document.createElement('canvas');
  void mv;
  drawMover(a, theme, 2, 2 + 6 * 18 + 4, 4);
}
drawAtlas();
