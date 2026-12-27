// Map editor core: document model, tools, undo/redo and canvas interaction (no React here).
import { TILE, T, TILE_DEFS, type ThemeId } from '../../shared/tiles.ts';
import { Level, encodeTiles, decodeTiles, moverPos, mapWarnings, type MapData, type Mover, MAP_LIMITS } from '../../shared/map.ts';
import { GameView } from '../game/view.ts';
import { getTileSprite } from '../game/art/world.ts';
import { audio } from '../game/audio/audio.ts';

export type Tool = 'brush' | 'eraser' | 'rect' | 'select' | 'hand' | 'mover';

interface Snap { w: number; h: number; tiles: Uint8Array; movers: Mover[] }

export interface EditorEvents {
  change(): void; // document changed (dirty)
  ui(): void; // selection/tool/hover changed
}

const MAX_UNDO = 120;

export class EditorCore {
  view: GameView;
  w: number;
  h: number;
  tiles: Uint8Array;
  movers: Mover[];
  theme: ThemeId;
  tool: Tool = 'brush';
  tile: number = T.GROUND;
  zoom = 2; // css pixels per game pixel
  grid = true;
  hover: { tx: number; ty: number } | null = null;
  sel: { x0: number; y0: number; x1: number; y1: number } | null = null;
  selMover = -1;
  clipboard: { w: number; h: number; tiles: Uint8Array } | null = null;
  version = 0; // increments on every document change
  private undo: Snap[] = [];
  private redo: Snap[] = [];
  private drag: null | { kind: 'paint' | 'erase' | 'rect' | 'select' | 'pan' | 'mover'; sx: number; sy: number; tx0: number; ty0: number; camX: number; camY: number; erase?: boolean; moverStart?: Mover; lx?: number; ly?: number } = null;
  private spaceDown = false;
  /** The last pointer was a finger: no hover ghost, and the last touched cell stays the paste target. */
  private finger = false;
  private touches = new Map<number, { x: number; y: number }>();
  /** Two fingers: pan and zoom, keeping the world point between them under them. */
  private pinch: { dist: number; zoom: number; wx: number; wy: number } | null = null;
  private stroke: { at: number; version: number; undo: Snap[]; redo: Snap[]; sel: EditorCore['sel']; selMover: number } | null = null;
  private ev: EditorEvents;
  private el: HTMLElement;
  private time = 0;
  rectPreview: { x0: number; y0: number; x1: number; y1: number; erase: boolean } | null = null;

  constructor(el: HTMLElement, data: MapData, theme: ThemeId, ev: EditorEvents) {
    this.el = el;
    this.ev = ev;
    this.w = data.w;
    this.h = data.h;
    this.tiles = decodeTiles(data.tiles, data.w * data.h);
    this.movers = data.movers.map((m) => ({ ...m }));
    this.theme = theme;
    this.view = new GameView(el, this.makeLevel(), theme);
    this.view.showNames = false;
    this.applyZoom(this.zoom, null);
    // frame the start point
    const L = this.view.level;
    this.view.camX = L.startX - this.view.vw * 0.3;
    this.view.camY = L.startY - this.view.vh * 0.6;
    this.bind();
  }

  private makeLevel(): Level {
    const lvl = new Level(this.data());
    // share the live tile array so edits are visible without rebuilding
    (lvl as unknown as { tiles: Uint8Array }).tiles = this.tiles;
    (lvl as unknown as { movers: Mover[] }).movers = this.movers;
    return lvl;
  }

  data(): MapData {
    return { v: 1, w: this.w, h: this.h, tiles: encodeTiles(this.tiles), movers: this.movers.map((m) => ({ ...m })) };
  }

  destroy() {
    this.unbind();
    this.view.destroy();
  }

  setTheme(t: ThemeId) {
    this.theme = t;
    this.view.setLevel(this.view.level, t);
  }

  // ------------------------------------------------------------ history

  private snapshot(): Snap {
    return { w: this.w, h: this.h, tiles: this.tiles.slice(), movers: this.movers.map((m) => ({ ...m })) };
  }

  private restore(s: Snap) {
    const resized = s.w !== this.w || s.h !== this.h;
    this.w = s.w; this.h = s.h;
    this.tiles = s.tiles.slice();
    this.movers = s.movers.map((m) => ({ ...m }));
    this.view.setLevel(this.makeLevel(), this.theme);
    if (resized) this.view.invalidateAll();
    this.selMover = -1;
    this.touch();
  }

  /** Call before a document mutation. */
  checkpoint() {
    this.undo.push(this.snapshot());
    if (this.undo.length > MAX_UNDO) this.undo.shift();
    this.redo = [];
  }

  doUndo() {
    const s = this.undo.pop();
    if (!s) return;
    this.redo.push(this.snapshot());
    this.restore(s);
    audio.play('undo');
  }

  doRedo() {
    const s = this.redo.pop();
    if (!s) return;
    this.undo.push(this.snapshot());
    this.restore(s);
    audio.play('undo', { pitch: 1.2 });
  }

  canUndo() { return this.undo.length > 0; }
  canRedo() { return this.redo.length > 0; }

  private touch() {
    this.version++;
    this.ev.change();
  }

  // ------------------------------------------------------------ editing primitives

  get(tx: number, ty: number) {
    if (tx < 0 || ty < 0 || tx >= this.w || ty >= this.h) return -1;
    return this.tiles[ty * this.w + tx];
  }

  /** Set one tile; returns true if it changed. Keeps START unique. */
  private put(tx: number, ty: number, id: number): boolean {
    if (tx < 0 || ty < 0 || tx >= this.w || ty >= this.h) return false;
    const i = ty * this.w + tx;
    if (this.tiles[i] === id) return false;
    if (id === T.START) {
      for (let k = 0; k < this.tiles.length; k++) if (this.tiles[k] === T.START) { this.tiles[k] = T.EMPTY; this.view.invalidateTile(k % this.w, Math.floor(k / this.w)); }
    }
    this.tiles[i] = id;
    this.view.invalidateTile(tx, ty);
    return true;
  }

  private line(x0: number, y0: number, x1: number, y1: number, id: number): number {
    // Bresenham so fast drags don't leave gaps
    let n = 0;
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      if (this.put(x0, y0, id)) n++;
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
    return n;
  }

  fillRect(x0: number, y0: number, x1: number, y1: number, id: number) {
    const ax = Math.max(0, Math.min(x0, x1)), bx = Math.min(this.w - 1, Math.max(x0, x1));
    const ay = Math.max(0, Math.min(y0, y1)), by = Math.min(this.h - 1, Math.max(y0, y1));
    if (id === T.START) { this.put(ax, by, id); return; }
    for (let y = ay; y <= by; y++) for (let x = ax; x <= bx; x++) this.put(x, y, id);
  }

  deleteSelection() {
    if (this.selMover >= 0) {
      this.checkpoint();
      this.movers.splice(this.selMover, 1);
      this.selMover = -1;
      this.touch();
      audio.play('erase');
      return;
    }
    if (!this.sel) return;
    this.checkpoint();
    this.fillRect(this.sel.x0, this.sel.y0, this.sel.x1, this.sel.y1, T.EMPTY);
    this.touch();
    audio.play('erase');
  }

  copySelection() {
    if (!this.sel) return;
    const ax = Math.min(this.sel.x0, this.sel.x1), ay = Math.min(this.sel.y0, this.sel.y1);
    const w = Math.abs(this.sel.x1 - this.sel.x0) + 1, h = Math.abs(this.sel.y1 - this.sel.y0) + 1;
    const t = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const v = this.get(ax + x, ay + y);
      t[y * w + x] = v === T.START ? T.EMPTY : Math.max(0, v);
    }
    this.clipboard = { w, h, tiles: t };
  }

  paste() {
    if (!this.clipboard || !this.hover) return;
    this.checkpoint();
    const c = this.clipboard;
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) {
      const v = c.tiles[y * c.w + x];
      if (v) this.put(this.hover.tx + x, this.hover.ty + y, v);
    }
    this.sel = { x0: this.hover.tx, y0: this.hover.ty, x1: this.hover.tx + c.w - 1, y1: this.hover.ty + c.h - 1 };
    this.touch();
    audio.play('place');
  }

  resize(nw: number, nh: number) {
    nw = Math.max(MAP_LIMITS.minW, Math.min(MAP_LIMITS.maxW, Math.round(nw)));
    nh = Math.max(MAP_LIMITS.minH, Math.min(MAP_LIMITS.maxH, Math.round(nh)));
    if (nw === this.w && nh === this.h) return;
    this.checkpoint();
    // anchor bottom-left so the ground stays where it is
    const out = new Uint8Array(nw * nh);
    const dy = nh - this.h;
    for (let y = 0; y < this.h; y++) for (let x = 0; x < Math.min(this.w, nw); x++) {
      const ny = y + dy;
      if (ny >= 0 && ny < nh) out[ny * nw + x] = this.tiles[y * this.w + x];
    }
    this.movers = this.movers.filter((m) => m.x < nw && m.y + dy >= 0 && m.y + dy < nh).map((m) => ({ ...m, y: m.y + dy }));
    this.w = nw; this.h = nh; this.tiles = out;
    this.view.setLevel(this.makeLevel(), this.theme);
    this.view.invalidateAll();
    this.view.camY += dy * TILE;
    this.touch();
  }

  updateMover(i: number, p: Partial<Mover>) {
    const m = this.movers[i];
    if (!m) return;
    this.checkpoint();
    Object.assign(m, p);
    m.w = Math.max(1, Math.min(6, Math.round(m.w)));
    m.dist = Math.max(-16, Math.min(16, Math.round(m.dist))) || 1;
    m.speed = Math.max(1, Math.min(8, Math.round(m.speed)));
    this.touch();
  }

  // ------------------------------------------------------------ view

  applyZoom(z: number, anchor: { cx: number; cy: number } | null) {
    z = Math.max(1, Math.min(5, Math.round(z)));
    const before = anchor ? this.view.toWorld(anchor.cx, anchor.cy) : null;
    this.zoom = z;
    this.view.fixedScale = Math.max(1, Math.round(z * Math.min(2, window.devicePixelRatio || 1)));
    this.view.resize();
    if (anchor && before) {
      const after = this.view.toWorld(anchor.cx, anchor.cy);
      this.view.camX += before.x - after.x;
      this.view.camY += before.y - after.y;
    }
    this.ev.ui();
  }

  private clampCam() {
    const v = this.view;
    v.camX = Math.max(-v.vw * 0.5, Math.min(this.w * TILE - v.vw * 0.5, v.camX));
    v.camY = Math.max(-v.vh * 0.5, Math.min(this.h * TILE - v.vh * 0.5, v.camY));
  }

  frame(dt: number) {
    this.time += dt;
    this.view.tick = Math.floor(this.time * 60);
    this.view.time = this.time;
    this.clampCam();
    this.view.render((ctx, cx, cy) => this.overlay(ctx, cx, cy));
  }

  private overlay(ctx: CanvasRenderingContext2D, cx: number, cy: number) {
    const v = this.view;
    // map bounds
    ctx.fillStyle = 'rgba(5,7,13,0.55)';
    const bx = -cx, by = -cy, bw = this.w * TILE, bh = this.h * TILE;
    if (bx > 0) ctx.fillRect(0, 0, bx, v.vh);
    if (bx + bw < v.vw) ctx.fillRect(bx + bw, 0, v.vw - bx - bw, v.vh);
    if (by > 0) ctx.fillRect(Math.max(0, bx), 0, Math.min(v.vw, bw), by);
    if (by + bh < v.vh) ctx.fillRect(Math.max(0, bx), by + bh, Math.min(v.vw, bw), v.vh - by - bh);
    ctx.fillStyle = 'rgba(85,221,245,0.5)';
    ctx.fillRect(bx, by - 1, bw, 1); ctx.fillRect(bx, by + bh, bw, 1); ctx.fillRect(bx - 1, by, 1, bh); ctx.fillRect(bx + bw, by, 1, bh);
    // grid
    if (this.grid) {
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      const x0 = Math.max(0, Math.floor(cx / TILE)), x1 = Math.min(this.w, Math.ceil((cx + v.vw) / TILE));
      const y0 = Math.max(0, Math.floor(cy / TILE)), y1 = Math.min(this.h, Math.ceil((cy + v.vh) / TILE));
      for (let x = x0; x <= x1; x++) ctx.fillRect(x * TILE - cx, y0 * TILE - cy, 1, (y1 - y0) * TILE);
      for (let y = y0; y <= y1; y++) ctx.fillRect(x0 * TILE - cx, y * TILE - cy, (x1 - x0) * TILE, 1);
    }
    // mover paths
    this.movers.forEach((m, i) => {
      const sx = m.x * TILE - cx, sy = m.y * TILE - cy;
      const ex = m.axis === 'x' ? sx + m.dist * TILE : sx;
      const ey = m.axis === 'y' ? sy + m.dist * TILE : sy;
      ctx.fillStyle = i === this.selMover ? 'rgba(255,214,92,0.9)' : 'rgba(255,255,255,0.35)';
      // dotted path from start to end
      const steps = Math.max(1, Math.round(Math.hypot(ex - sx, ey - sy) / 4));
      for (let k = 0; k <= steps; k++) {
        const px = Math.round(sx + ((ex - sx) * k) / steps + (m.w * TILE) / 2), py = Math.round(sy + ((ey - sy) * k) / steps + 3);
        ctx.fillRect(px, py, 1, 1);
      }
      // ghost of both end positions
      ctx.strokeStyle = i === this.selMover ? '#ffd65c' : 'rgba(255,255,255,0.3)';
      ctx.lineWidth = 1;
      ctx.strokeRect(sx + 0.5, sy + 0.5, m.w * TILE - 1, 7);
      ctx.strokeRect(ex + 0.5, ey + 0.5, m.w * TILE - 1, 7);
      if (i === this.selMover) {
        const p = moverPos(m, this.view.tick);
        ctx.strokeStyle = '#ffd65c';
        ctx.strokeRect(Math.round(p.x) - cx - 1.5, Math.round(p.y) - cy - 1.5, m.w * TILE + 2, 10);
      }
    });
    // rect preview
    const r = this.rectPreview;
    if (r) {
      const ax = Math.min(r.x0, r.x1), ay = Math.min(r.y0, r.y1), bx2 = Math.max(r.x0, r.x1), by2 = Math.max(r.y0, r.y1);
      ctx.fillStyle = r.erase ? 'rgba(255,100,117,0.25)' : 'rgba(85,221,245,0.22)';
      ctx.fillRect(ax * TILE - cx, ay * TILE - cy, (bx2 - ax + 1) * TILE, (by2 - ay + 1) * TILE);
    }
    // selection
    if (this.sel) {
      const ax = Math.min(this.sel.x0, this.sel.x1), ay = Math.min(this.sel.y0, this.sel.y1);
      const bw2 = (Math.abs(this.sel.x1 - this.sel.x0) + 1) * TILE, bh2 = (Math.abs(this.sel.y1 - this.sel.y0) + 1) * TILE;
      const x = ax * TILE - cx, y = ay * TILE - cy;
      const t = Math.floor(this.time * 8);
      ctx.fillStyle = 'rgba(255,214,92,0.12)';
      ctx.fillRect(x, y, bw2, bh2);
      ctx.fillStyle = '#ffd65c';
      for (let i = 0; i < bw2; i++) if (((i + t) >> 1) % 2 === 0) { ctx.fillRect(x + i, y, 1, 1); ctx.fillRect(x + i, y + bh2 - 1, 1, 1); }
      for (let i = 0; i < bh2; i++) if (((i + t) >> 1) % 2 === 0) { ctx.fillRect(x, y + i, 1, 1); ctx.fillRect(x + bw2 - 1, y + i, 1, 1); }
    }
    // hover ghost
    const h = this.hover;
    if (h && !this.finger && !this.drag && h.tx >= 0 && h.ty >= 0 && h.tx < this.w && h.ty < this.h) {
      const x = h.tx * TILE - cx, y = h.ty * TILE - cy;
      if (this.tool === 'brush' || this.tool === 'rect') {
        const spr = getTileSprite(this.theme, this.tile, 0, 0);
        if (spr) { ctx.globalAlpha = 0.6; ctx.drawImage(spr, x, y + 16 - spr.height); ctx.globalAlpha = 1; }
      } else if (this.tool === 'mover') {
        ctx.globalAlpha = 0.5;
        ctx.fillStyle = '#55ddf5';
        ctx.fillRect(x, y, 3 * TILE, 6);
        ctx.globalAlpha = 1;
      }
      ctx.strokeStyle = this.tool === 'eraser' ? '#ff6475' : '#f2f5fa';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, TILE - 1, TILE - 1);
    }
  }

  // ------------------------------------------------------------ input

  private cell(e: { clientX: number; clientY: number }) {
    const p = this.view.toWorld(e.clientX, e.clientY);
    return { tx: Math.floor(p.x / TILE), ty: Math.floor(p.y / TILE), px: p.x, py: p.y };
  }

  private moverAt(px: number, py: number): number {
    for (let i = this.movers.length - 1; i >= 0; i--) {
      const m = this.movers[i];
      const a = moverPos(m, this.view.tick);
      const s = { x: m.x * TILE, y: m.y * TILE };
      for (const p of [a, s]) if (px >= p.x && px < p.x + m.w * TILE && py >= p.y - 2 && py < p.y + 10) return i;
    }
    return -1;
  }

  private mid() {
    const [a, b] = [...this.touches.values()];
    return { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, dist: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) };
  }

  /** Second finger down: the first one was not drawing. Takes back what it just did. */
  private startPinch() {
    const s = this.stroke;
    this.stroke = null;
    this.rectPreview = null;
    this.drag = null;
    this.el.classList.remove('panning');
    if (s && performance.now() - s.at < 350) {
      if (this.version !== s.version) {
        const before = this.undo[this.undo.length - 1];
        if (before) this.restore(before);
        this.version = s.version;
      }
      this.undo = s.undo; this.redo = s.redo; this.sel = s.sel; this.selMover = s.selMover;
    }
    const m = this.mid(), w = this.view.toWorld(m.cx, m.cy);
    this.pinch = { dist: m.dist, zoom: this.zoom, wx: w.x, wy: w.y };
    this.ev.ui();
  }

  private movePinch() {
    const p = this.pinch!;
    if (this.touches.size < 2) return;
    const m = this.mid();
    const want = Math.max(1, Math.min(5, p.zoom * (m.dist / p.dist)));
    if (Math.abs(want - this.zoom) > 0.6) this.applyZoom(want, null);
    const now = this.view.toWorld(m.cx, m.cy);
    this.view.camX += p.wx - now.x;
    this.view.camY += p.wy - now.y;
  }

  private onDown = (e: PointerEvent) => {
    audio.unlock();
    try { this.el.setPointerCapture(e.pointerId); } catch { /* already lifted */ }
    this.finger = e.pointerType === 'touch';
    if (this.finger) {
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch) return;
      if (this.touches.size === 2) { this.startPinch(); return; }
      this.stroke = { at: performance.now(), version: this.version, undo: this.undo.slice(), redo: this.redo, sel: this.sel, selMover: this.selMover };
    }
    const c = this.cell(e);
    const base = { sx: e.clientX, sy: e.clientY, tx0: c.tx, ty0: c.ty, camX: this.view.camX, camY: this.view.camY };
    if (e.button === 1 || this.tool === 'hand' || this.spaceDown) {
      this.drag = { kind: 'pan', ...base };
      this.el.classList.add('panning');
      return;
    }
    if (e.altKey) { // eyedropper
      const t = this.get(c.tx, c.ty);
      if (t > 0) { this.tile = t; this.tool = 'brush'; this.ev.ui(); }
      return;
    }
    const erase = e.button === 2 || this.tool === 'eraser';
    if (this.tool === 'mover' && e.button === 0) {
      const hit = this.moverAt(c.px, c.py);
      if (hit >= 0) {
        this.selMover = hit;
        this.checkpoint();
        this.drag = { kind: 'mover', ...base, moverStart: { ...this.movers[hit] } };
      } else if (c.tx >= 0 && c.ty >= 0 && c.tx < this.w && c.ty < this.h) {
        if (this.movers.length >= MAP_LIMITS.maxMovers) return;
        this.checkpoint();
        this.movers.push({ x: c.tx, y: c.ty, w: 3, axis: 'x', dist: 4, speed: 3 });
        this.selMover = this.movers.length - 1;
        this.touch();
        audio.play('place');
      }
      this.ev.ui();
      return;
    }
    this.selMover = -1;
    if (this.tool === 'select' && !erase) {
      this.sel = { x0: c.tx, y0: c.ty, x1: c.tx, y1: c.ty };
      this.drag = { kind: 'select', ...base };
      this.ev.ui();
      return;
    }
    if (this.tool === 'rect') {
      this.drag = { kind: 'rect', ...base, erase };
      this.rectPreview = { x0: c.tx, y0: c.ty, x1: c.tx, y1: c.ty, erase };
      return;
    }
    this.checkpoint();
    this.drag = { kind: erase ? 'erase' : 'paint', ...base, lx: c.tx, ly: c.ty };
    if (this.put(c.tx, c.ty, erase ? T.EMPTY : this.tile)) { this.touch(); audio.play(erase ? 'erase' : 'place'); }
  };

  private onMove = (e: PointerEvent) => {
    this.finger = e.pointerType === 'touch';
    if (this.finger) {
      const t = this.touches.get(e.pointerId);
      if (!t) return;
      t.x = e.clientX; t.y = e.clientY;
      if (this.pinch) { this.movePinch(); return; }
    }
    const c = this.cell(e);
    const prev = this.hover;
    this.hover = { tx: c.tx, ty: c.ty };
    const d = this.drag;
    if (d) {
      if (d.kind === 'pan') {
        const r = this.view.canvas.getBoundingClientRect();
        this.view.camX = d.camX - ((e.clientX - d.sx) / r.width) * this.view.vw;
        this.view.camY = d.camY - ((e.clientY - d.sy) / r.height) * this.view.vh;
      } else if (d.kind === 'paint' || d.kind === 'erase') {
        const n = this.line(d.lx ?? c.tx, d.ly ?? c.ty, c.tx, c.ty, d.kind === 'erase' ? T.EMPTY : this.tile);
        d.lx = c.tx; d.ly = c.ty;
        if (n) { this.touch(); audio.play(d.kind === 'erase' ? 'erase' : 'place'); }
      } else if (d.kind === 'rect' && this.rectPreview) {
        this.rectPreview.x1 = c.tx; this.rectPreview.y1 = c.ty;
      } else if (d.kind === 'select' && this.sel) {
        this.sel.x1 = c.tx; this.sel.y1 = c.ty;
      } else if (d.kind === 'mover' && d.moverStart && this.selMover >= 0) {
        const m = this.movers[this.selMover];
        m.x = Math.max(0, Math.min(this.w - 1, d.moverStart.x + (c.tx - d.tx0)));
        m.y = Math.max(0, Math.min(this.h - 1, d.moverStart.y + (c.ty - d.ty0)));
        this.touch();
      }
    }
    if (!prev || prev.tx !== c.tx || prev.ty !== c.ty) this.ev.ui();
  };

  private onUp = (e: PointerEvent) => {
    if (e.pointerType === 'touch') {
      this.touches.delete(e.pointerId);
      if (this.pinch) { if (!this.touches.size) this.pinch = null; return; } // the finger left over does not draw
      const c = this.cell(e);
      if (e.type === 'pointerup') this.hover = { tx: c.tx, ty: c.ty };
    }
    const d = this.drag;
    this.drag = null;
    this.el.classList.remove('panning');
    if (!d) return;
    if (d.kind === 'rect' && this.rectPreview) {
      const r = this.rectPreview;
      this.checkpoint();
      this.fillRect(r.x0, r.y0, r.x1, r.y1, r.erase ? T.EMPTY : this.tile);
      this.rectPreview = null;
      this.touch();
      audio.play(r.erase ? 'erase' : 'place');
    } else if (d.kind === 'select' && this.sel && this.sel.x0 === this.sel.x1 && this.sel.y0 === this.sel.y1 && d.tx0 === this.sel.x0) {
      // single click with select tool: keep a 1x1 selection
    }
    this.ev.ui();
  };

  private onLeave = (e: PointerEvent) => { if (e.pointerType === 'touch') return; this.hover = null; this.ev.ui(); };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey || !e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX) && !e.altKey && this.wheelZooms) {
      this.applyZoom(this.zoom + (e.deltaY < 0 ? 1 : -1), { cx: e.clientX, cy: e.clientY });
    } else {
      const dx = e.shiftKey ? e.deltaY : e.deltaX, dy = e.shiftKey ? 0 : e.deltaY;
      this.view.camX += dx / this.zoom;
      this.view.camY += dy / this.zoom;
    }
  };
  wheelZooms = true;

  private onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
    if (e.type === 'keyup') { if (e.code === 'Space') { this.spaceDown = false; this.el.classList.remove('pan'); } return; }
    const mod = e.ctrlKey || e.metaKey;
    if (e.code === 'Space') { this.spaceDown = true; this.el.classList.add('pan'); e.preventDefault(); return; }
    if (mod && e.code === 'KeyZ') { e.preventDefault(); if (e.shiftKey) this.doRedo(); else this.doUndo(); return; }
    if (mod && e.code === 'KeyY') { e.preventDefault(); this.doRedo(); return; }
    if (mod && e.code === 'KeyC') { this.copySelection(); return; }
    if (mod && e.code === 'KeyV') { this.paste(); return; }
    if (mod) return;
    const pan = 48;
    switch (e.code) {
      case 'KeyB': this.tool = 'brush'; break;
      case 'KeyE': this.tool = 'eraser'; break;
      case 'KeyR': this.tool = 'rect'; break;
      case 'KeyV': this.tool = 'select'; break;
      case 'KeyH': this.tool = 'hand'; break;
      case 'KeyM': this.tool = 'mover'; break;
      case 'KeyG': this.grid = !this.grid; break;
      case 'Delete': case 'Backspace': this.deleteSelection(); break;
      case 'Escape': this.sel = null; this.selMover = -1; break;
      case 'Equal': case 'NumpadAdd': this.applyZoom(this.zoom + 1, null); break;
      case 'Minus': case 'NumpadSubtract': this.applyZoom(this.zoom - 1, null); break;
      case 'ArrowLeft': case 'KeyA': this.view.camX -= pan; break;
      case 'ArrowRight': case 'KeyD': this.view.camX += pan; break;
      case 'ArrowUp': case 'KeyW': this.view.camY -= pan; break;
      case 'ArrowDown': case 'KeyS': this.view.camY += pan; break;
      default: return;
    }
    e.preventDefault();
    this.ev.ui();
  };

  private onCtx = (e: Event) => e.preventDefault();

  private bind() {
    this.el.addEventListener('pointerdown', this.onDown);
    this.el.addEventListener('pointermove', this.onMove);
    this.el.addEventListener('pointerup', this.onUp);
    this.el.addEventListener('pointercancel', this.onUp);
    this.el.addEventListener('pointerleave', this.onLeave);
    this.el.addEventListener('wheel', this.onWheel, { passive: false });
    this.el.addEventListener('contextmenu', this.onCtx);
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKey);
  }

  private unbind() {
    this.el.removeEventListener('pointerdown', this.onDown);
    this.el.removeEventListener('pointermove', this.onMove);
    this.el.removeEventListener('pointerup', this.onUp);
    this.el.removeEventListener('pointercancel', this.onUp);
    this.el.removeEventListener('pointerleave', this.onLeave);
    this.el.removeEventListener('wheel', this.onWheel);
    this.el.removeEventListener('contextmenu', this.onCtx);
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKey);
  }

  /** Bottom-centre px of the hovered cell, used for "test from here". */
  hoverSpawn(): { x: number; y: number } | null {
    if (!this.hover) return null;
    return { x: this.hover.tx * TILE + TILE / 2, y: (this.hover.ty + 1) * TILE };
  }

  counts() {
    let start = 0, finish = 0, cp = 0;
    for (const t of this.tiles) { if (t === T.START) start++; else if (t === T.FINISH) finish++; else if (t === T.CHECKPOINT) cp++; }
    return { start, finish, cp, movers: this.movers.length };
  }

  /** Non-blocking design warnings (e.g. an unpaired portal). */
  warnings(): string[] {
    return mapWarnings(this.tiles);
  }
}

export const PALETTE_GROUPS: { title: string; ids: number[] }[] = [
  { title: '지형', ids: [T.GROUND, T.BLOCK, T.PLATFORM] },
  { title: '장애물', ids: [T.SPIKE_UP, T.SPIKE_DOWN, T.SPIKE_LEFT, T.SPIKE_RIGHT] },
  { title: '지점', ids: [T.JUMP_PAD, T.CHECKPOINT, T.START, T.FINISH] },
  { title: '기믹', ids: [T.CRUMBLE, T.CRACKED, T.SWITCH, T.SW_RED, T.SW_BLUE, T.BEAT_A, T.BEAT_B, T.BOOST_R, T.BOOST_L, T.CONVEYOR_R, T.CONVEYOR_L, T.DASH_ORB, T.PORTAL_A, T.PORTAL_B] },
  { title: '장식', ids: TILE_DEFS.filter((d) => d.category === 'deco').map((d) => d.id) },
];
