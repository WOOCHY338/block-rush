// Map thumbnails: a real 1:1 pixel-art crop around the start point (256x112), cached as data URLs.
import { TILE, T, type ThemeId } from '../../shared/tiles.ts';
import { Level, moverPos, type MapData } from '../../shared/map.ts';
import { getTileSprite, computeMask, drawBackground, drawMover, getFinishSprite, getCheckpointSprite, getPadSprite } from './art/world.ts';
import { OFFICIAL_MAPS } from '../../shared/officialMaps.ts';

export const THUMB_W = 256;
export const THUMB_H = 112;

const cache = new Map<string, string>();

export function renderThumb(data: MapData, theme: ThemeId, focus: 'start' | 'overview' = 'start'): HTMLCanvasElement {
  const L = new Level(data);
  const c = document.createElement('canvas');
  c.width = THUMB_W;
  c.height = THUMB_H;
  const g = c.getContext('2d')!;
  g.imageSmoothingEnabled = false;
  let camX = Math.max(0, Math.min(L.pxW - THUMB_W, L.startX - 56));
  let camY = Math.max(0, Math.min(L.pxH - THUMB_H, L.startY - THUMB_H + 34));
  if (focus === 'overview') { camX = Math.max(0, L.pxW / 2 - THUMB_W / 2); }
  camX = Math.round(camX); camY = Math.round(camY);
  drawBackground(g, theme, camX, camY, THUMB_W, THUMB_H, 0);
  const get = (x: number, y: number) => L.get(x, y);
  const tx0 = Math.floor(camX / TILE), ty0 = Math.floor(camY / TILE);
  for (let ty = ty0; ty <= ty0 + Math.ceil(THUMB_H / TILE); ty++) {
    for (let tx = tx0; tx <= tx0 + Math.ceil(THUMB_W / TILE); tx++) {
      const t = L.get(tx, ty);
      if (!t) continue;
      let spr: HTMLCanvasElement | null;
      if (t === T.FINISH) spr = getFinishSprite(0);
      else if (t === T.CHECKPOINT) spr = getCheckpointSprite(theme, false, 0);
      else if (t === T.JUMP_PAD) spr = getPadSprite(theme, 0);
      else spr = getTileSprite(theme, t, computeMask(get, L.w, L.h, tx, ty), ((tx * 73856093) ^ (ty * 19349663)) & 255);
      if (spr) g.drawImage(spr, tx * TILE - camX + (16 - spr.width) / 2, (ty + 1) * TILE - spr.height - camY);
    }
  }
  for (const m of L.movers) {
    const p = moverPos(m, 0);
    drawMover(g, theme, Math.round(p.x) - camX, Math.round(p.y) - camY, m.w);
  }
  return c;
}

export function thumbURL(id: string, data: MapData | null, theme: ThemeId, stored: string | null): string | null {
  if (stored) return stored;
  const key = id + '|' + theme;
  const hit = cache.get(key);
  if (hit) return hit;
  const d = data ?? OFFICIAL_MAPS.find((m) => m.id === id)?.data ?? null;
  if (!d) return null;
  try {
    const url = renderThumb(d, theme).toDataURL('image/png');
    cache.set(key, url);
    return url;
  } catch {
    return null;
  }
}
