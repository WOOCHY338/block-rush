// Game renderer: low-res pixel buffer upscaled by an integer factor, parallax background,
// chunk-cached tile layer, actors with squash & stretch, particles, camera and screen shake.
import { TILE, T, IS_DECO, IS_ANIM, type ThemeId } from '../../shared/tiles.ts';
import { Level, moverPos } from '../../shared/map.ts';
import {
  P as PHYS, EV_JUMP, EV_AIRJUMP, EV_LAND, EV_PAD, EV_DIE, EV_RESPAWN, EV_CHECKPOINT, EV_FINISH,
  EV_DASH, EV_BREAK, EV_ORB, EV_SWITCH, EV_PORTAL, EV_BOOST, EV_CRUMBLE, EV_DRAFT, EV_START, DRAFT,
  beatPhase, beatLeft, isGone, crumbleAt, type PlayerState,
} from '../../shared/physics.ts';
import { colorOf, type Look } from '../../shared/cosmetics.ts';
import { isOfficialAccount } from '../../shared/official.ts';
import { getTileSprite, computeMask, getCheckpointSprite, getFinishSprite, getPadSprite, drawMover, drawBackground, themeInfo, getGimmickSprite, type GimmickLook } from './art/world.ts';
import { getCharFrame, CHAR_W, CHAR_H, CHAR_ANIM_FRAMES, CHAR_ANIM_FPS, type CharAnim } from './art/character.ts';
import { audio } from './audio/audio.ts';
import { settings } from '../state/settings.ts';
import { phoneUI } from './input.ts';

export interface Actor {
  id: string;
  look: Look;
  name: string;
  self: boolean;
  x: number; // hitbox left/top (px)
  y: number;
  vx: number;
  vy: number;
  grounded: boolean;
  face: number;
  dead: boolean;
  finished: boolean;
  // visual
  anim: CharAnim;
  animT: number;
  sx: number; // squash/stretch scale
  sy: number;
  flash: number;
  ghosts: { x: number; y: number; f: HTMLCanvasElement; flip: boolean; life: number }[];
  ghostT: number;
  trailT: number;
  rank: number | null;
  /** In a RUSH dash this tick (local state or snapshot flag bit 32). */
  dashing: boolean;
  /** Draft (차지 대시) boost active (local state or snapshot flag bit 64). */
  drafting: boolean;
}

interface Particle {
  x: number; y: number; vx: number; vy: number; life: number; max: number; color: string; size: number; g: number; drag: number; kind: 0 | 1 | 2; // 0 square, 1 ring, 2 spark
}

const CHUNK = 32; // tiles
/** Where the followed racer sits on screen (0 = top): low, with open sky above, on every map. */
const FRAME_Y = 0.67;
/** How far the camera may leave the map vertically to keep that framing (px). */
const OVER_TOP = 10 * TILE, OVER_BOTTOM = 3 * TILE;
/** Phone held upright: the racer sits higher, clear of the touch pads. */
const FRAME_Y_TALL = 0.62;

export class GameView {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private buf: HTMLCanvasElement;
  private bctx: CanvasRenderingContext2D;
  scale = 3;
  vw = 480;
  vh = 270;
  level: Level;
  theme: ThemeId;
  camX = 0;
  camY = 0;
  /** Game framing (racer low on screen on every map). Off for small previews. */
  framing = true;
  private tall = false; // phone held upright
  private portalCut = false; // went through a portal: jump to its height instead of panning
  private footY = 0; // last standing height of the followed racer
  private shakeT = 0;
  private shakeMag = 0;
  private flashT = 0;
  private flashColor = '#ffffff';
  readonly actors = new Map<string, Actor>();
  private particles: Particle[] = [];
  private chunks = new Map<string, HTMLCanvasElement>();
  private padHits = new Map<number, number>(); // tile index -> time
  activeCheckpoint = -1;
  /**
   * The followed player's simulation state: gimmick tiles (broken/crumbling blocks, switch colour,
   * collected orbs) are drawn from it. Set every frame by LocalRun / OnlineRace (null = default look).
   */
  world: PlayerState | null = null;
  /** Dash charges the map grants (0 hides the dash pip unless an orb gave one). */
  dashCap = 0;
  private seenGone = new Set<number>();
  private seenWorld: PlayerState | null = null;
  private swFlash = 0;
  tick = 0; // for movers and beat blocks
  time = 0; // seconds
  follow: string | null = null;
  private ro: ResizeObserver;
  private dust: string;
  showNames = true;
  /** Silence gameplay sfx (menu previews). */
  muted = false;
  /** Editor zoom: force an integer pixel scale instead of the automatic one. */
  fixedScale: number | null = null;
  /** Called after resize (editor uses it to keep the view stable). */
  onResize: (() => void) | null = null;

  constructor(container: HTMLElement, level: Level, theme: ThemeId) {
    this.level = level;
    this.theme = theme;
    this.dust = themeInfo(theme).dust;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'game-canvas';
    container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
    this.buf = document.createElement('canvas');
    this.bctx = this.buf.getContext('2d')!;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.resize();
    this.camX = Math.max(0, level.startX - this.vw / 3);
    this.camY = Math.max(0, Math.min(level.pxH - this.vh, level.startY - this.vh * 0.6));
  }

  destroy() {
    this.ro.disconnect();
    this.canvas.remove();
  }

  setLevel(level: Level, theme: ThemeId) {
    this.level = level;
    this.theme = theme;
    this.dust = themeInfo(theme).dust;
    this.chunks.clear();
  }

  /** Invalidate cached tile chunks around a tile (editor). */
  invalidateTile(tx: number, ty: number) {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      this.chunks.delete(`${Math.floor((tx + dx) / CHUNK)},${Math.floor((ty + dy) / CHUNK)}`);
    }
  }

  invalidateAll() { this.chunks.clear(); }

  resize() {
    const r = this.canvas.parentElement!.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(1, Math.floor(r.width * dpr));
    const H = Math.max(1, Math.floor(r.height * dpr));
    // integer scale so that roughly 17–19 tiles are visible vertically
    const target = settings.get().zoom === 'far' ? 340 : 280;
    this.scale = this.fixedScale ?? Math.max(1, Math.round(H / target));
    // a phone held upright: fit about 20 tiles across instead
    const was = this.tall;
    this.tall = this.framing && this.fixedScale === null && W < H && phoneUI();
    if (this.tall) this.scale = Math.max(1, Math.min(this.scale, Math.round(W / (settings.get().zoom === 'far' ? 400 : 360))));
    this.vw = Math.ceil(W / this.scale);
    this.vh = Math.ceil(H / this.scale);
    this.buf.width = this.vw;
    this.buf.height = this.vh;
    this.canvas.width = this.vw * this.scale;
    this.canvas.height = this.vh * this.scale;
    this.canvas.style.width = (this.vw * this.scale) / dpr + 'px';
    this.canvas.style.height = (this.vh * this.scale) / dpr + 'px';
    this.ctx.imageSmoothingEnabled = false;
    this.bctx.imageSmoothingEnabled = false;
    if (was !== this.tall) this.snapCamera(); // the phone was turned
    this.onResize?.();
  }

  // ---------------------------------------------------------------- actors

  addActor(id: string, look: Look, name: string, self: boolean): Actor {
    const a: Actor = {
      id, look, name, self, x: this.level.startX - PHYS.W / 2, y: this.level.startY - PHYS.H, vx: 0, vy: 0,
      grounded: true, face: 1, dead: false, finished: false, anim: 'idle', animT: 0, sx: 1, sy: 1, flash: 0,
      ghosts: [], ghostT: 0, trailT: 0, rank: null, dashing: false, drafting: false,
    };
    this.actors.set(id, a);
    return a;
  }

  /** React to simulation events of an actor (feedback / "타격감"). */
  events(a: Actor, ev: number, s?: PlayerState | null) {
    if (!ev) return;
    if ((ev & EV_PORTAL) && a.self) this.portalCut = true;
    const loud = a.self ? 1 : 0.35;
    const pan = a.self ? 0 : Math.max(-1, Math.min(1, (a.x - this.camX - this.vw / 2) / (this.vw / 2)));
    const near = a.self || Math.abs(a.x - (this.camX + this.vw / 2)) < this.vw;
    const fx = a.x + PHYS.W / 2, fy = a.y + PHYS.H;
    const body = colorOf(a.look.color);
    if (ev & EV_JUMP) {
      a.sx = 0.7; a.sy = 1.35;
      this.burst(fx, fy, 5, this.dust, { spread: 1.2, up: 0.6, life: 16 });
      if (near && !this.muted) audio.play('jump', { vol: loud, pan });
    }
    if (ev & EV_AIRJUMP) {
      a.sx = 0.75; a.sy = 1.3;
      this.ring(fx, fy - 2, '#f2f5fa');
      if (near && !this.muted) audio.play('airjump', { vol: loud, pan });
    }
    if (ev & EV_LAND) {
      const hard = Math.min(1, Math.abs(a.vy) / PHYS.MAX_FALL + 0.35);
      a.sx = 1.25 + hard * 0.15; a.sy = 0.75 - hard * 0.1;
      this.burst(fx, fy, 4 + Math.round(hard * 4), this.dust, { spread: 1.6, up: 0.4, life: 18, side: true });
      if (a.self && hard > 0.8) this.shake(1.4, 0.12);
      if (near && !this.muted) audio.play('land', { vol: loud * (0.5 + hard * 0.6), pan });
    }
    if (ev & EV_PAD) {
      a.sx = 0.65; a.sy = 1.45;
      const tx = Math.floor(fx / TILE), ty = Math.floor((fy - 1) / TILE);
      for (let dy = -1; dy <= 1; dy++) {
        const idx = (ty + dy) * this.level.w + tx;
        if (this.level.tiles[idx] === T.JUMP_PAD) this.padHits.set(idx, this.time);
      }
      this.burst(fx, fy, 8, themeInfo(this.theme).accent, { spread: 1.4, up: 1.8, life: 22, kind: 2 });
      if (near && !this.muted) audio.play('pad', { vol: loud, pan });
    }
    if (ev & EV_DIE) {
      a.flash = 1;
      this.burst(fx, fy - 6, 18, body.base, { spread: 2.6, up: 2.2, life: 34, g: 0.12 });
      this.burst(fx, fy - 6, 6, '#f2f5fa', { spread: 2, up: 1.5, life: 20, kind: 2 });
      if (a.self) { this.shake(3, 0.22); this.flash('#ff6475', 0.12); }
      if (near && !this.muted) audio.play('die', { vol: loud, pan });
    }
    if (ev & EV_RESPAWN) {
      this.ring(fx, fy - 6, body.light);
      a.sx = 0.6; a.sy = 1.4;
      if (a.self) audio.play('respawn', { vol: 0.8 });
    }
    if (ev & EV_CHECKPOINT) {
      if (a.self) {
        this.burst(fx, fy - 8, 10, '#58e6a5', { spread: 1.5, up: 1.6, life: 26, kind: 2 });
        audio.play('checkpoint');
      }
    }
    if (ev & EV_DASH) {
      a.sx = 1.45; a.sy = 0.7;
      a.dashing = true;
      const dir = s ? s.dashDir : a.face;
      this.burst(fx - dir * 4, fy - 6, 8, '#f2f5fa', { spread: 1.2, up: 0.6, life: 14, kind: 2 });
      this.ring(fx, fy - 6, body.light);
      if (a.self) { this.shake(1.6, 0.1); }
      if (near && !this.muted) audio.play('dash', { vol: loud, pan });
    }
    if (ev & EV_BREAK) {
      if (a.self) { this.shake(3.2, 0.18); this.flash('#ffd65c', 0.06); }
      if (near && !this.muted) audio.play('break', { vol: loud, pan });
    }
    if (ev & EV_CRUMBLE) {
      if (near && !this.muted) audio.play('crumble', { vol: loud * 0.8, pan });
    }
    if (ev & EV_ORB) {
      a.flash = 0.7;
      this.ring(fx, fy - 6, '#7fe8ff');
      if (near && !this.muted) audio.play('orb', { vol: loud, pan });
    }
    if (ev & EV_SWITCH) {
      if (a.self) { this.swFlash = 1; this.shake(1.2, 0.08); }
      if (a.self && !this.muted) audio.play('switch', { vol: 1, pan });
    }
    if (ev & EV_PORTAL) {
      const col = '#c48aff';
      this.burst(fx, fy - 6, 10, col, { spread: 1.6, up: 1.2, life: 20, kind: 2 });
      if (s) {
        const nx = s.x + PHYS.W / 2, ny = s.y + PHYS.H;
        this.ring(nx, ny - 6, '#fff2b0');
        this.burst(nx, ny - 6, 10, '#ffb84a', { spread: 1.6, up: 1.2, life: 20, kind: 2 });
        a.x = s.x; a.y = s.y; a.ghosts = [];
      }
      a.sx = 0.6; a.sy = 1.4;
      if (near && !this.muted) audio.play('portal', { vol: loud, pan });
    }
    if (ev & (EV_BOOST | EV_START)) {
      a.sx = 1.4; a.sy = 0.75;
      this.burst(fx, fy, 8, '#ffd65c', { spread: 1.8, up: 0.8, life: 18, kind: 2, side: true });
      if (a.self) this.shake(1.4, 0.1);
      if (near && !this.muted) audio.play('boost', { vol: loud, pan });
    }
    if (ev & EV_DRAFT) {
      a.sx = 1.3; a.sy = 0.8;
      a.drafting = true;
      this.ring(fx, fy - 6, '#7fe8ff');
      this.burst(fx - a.face * 6, fy - 6, 10, '#bff6ff', { spread: 1.6, up: 0.5, life: 18, kind: 2 });
      if (a.self) { this.shake(1.2, 0.1); this.flash('#7fe8ff', 0.08); }
      if (near && !this.muted) audio.play('draft', { vol: loud, pan });
    }
    if (ev & EV_FINISH) {
      a.sx = 0.7; a.sy = 1.3;
      this.confetti(fx, fy - 10, a.self ? 40 : 14);
      if (a.self) { this.flash('#ffffff', 0.18); this.shake(2, 0.15); }
      else if (near && !this.muted) audio.play('finish', { vol: 0.4, pan });
    }
  }

  // ---------------------------------------------------------------- effects

  shake(mag: number, dur: number) {
    if (!settings.get().shake) return;
    if (mag >= this.shakeMag || this.shakeT <= 0) { this.shakeMag = mag; this.shakeT = dur; }
  }

  flash(color: string, dur: number) {
    if (!settings.get().flash) return;
    this.flashColor = color;
    this.flashT = dur;
  }

  private spawn(p: Particle) {
    if (this.particles.length > 600) this.particles.shift();
    this.particles.push(p);
  }

  burst(x: number, y: number, n: number, color: string, o: { spread?: number; up?: number; life?: number; g?: number; kind?: 0 | 1 | 2; side?: boolean } = {}) {
    const spread = o.spread ?? 1, up = o.up ?? 1, life = o.life ?? 20;
    for (let i = 0; i < n; i++) {
      const vx = o.side ? (i % 2 ? 1 : -1) * (0.4 + Math.random() * spread) : (Math.random() - 0.5) * 2 * spread;
      this.spawn({ x, y, vx, vy: -Math.random() * up, life: life * (0.6 + Math.random() * 0.5), max: life, color, size: Math.random() < 0.3 ? 2 : 1, g: o.g ?? 0.05, drag: 0.94, kind: o.kind ?? 0 });
    }
  }

  ring(x: number, y: number, color: string) {
    this.spawn({ x, y, vx: 0, vy: 0, life: 14, max: 14, color, size: 1, g: 0, drag: 1, kind: 1 });
  }

  confetti(x: number, y: number, n: number) {
    const cols = ['#55ddf5', '#ffd65c', '#58e6a5', '#ff6475', '#f2f5fa', '#a77bff'];
    for (let i = 0; i < n; i++) {
      this.spawn({ x, y, vx: (Math.random() - 0.5) * 4, vy: -1.5 - Math.random() * 3, life: 50 + Math.random() * 30, max: 80, color: cols[i % cols.length], size: Math.random() < 0.5 ? 2 : 1, g: 0.08, drag: 0.97, kind: 0 });
    }
  }

  private trail(a: Actor) {
    const t = a.look.trail;
    if (t === 't_none' || a.dead) return;
    if (Math.abs(a.vx) < 1.2 && a.grounded) return;
    a.trailT++;
    if (a.trailT % 3) return;
    const x = a.x + PHYS.W / 2 - a.face * 4, y = a.y + PHYS.H - 3 - Math.random() * 6;
    switch (t) {
      case 't_spark': this.spawn({ x, y, vx: -a.face * 0.2, vy: -0.2, life: 18, max: 18, color: Math.random() < 0.5 ? '#fff2b0' : '#ffffff', size: 1, g: 0, drag: 0.95, kind: 2 }); break;
      case 't_leaf': this.spawn({ x, y, vx: -a.face * 0.4, vy: -0.3, life: 30, max: 30, color: Math.random() < 0.5 ? '#58e6a5' : '#a8e868', size: 2, g: 0.02, drag: 0.96, kind: 0 }); break;
      case 't_bubble': this.spawn({ x, y, vx: -a.face * 0.2, vy: -0.4, life: 26, max: 26, color: '#b4f4ff', size: 3, g: -0.005, drag: 0.98, kind: 1 }); break;
      case 't_flame': this.spawn({ x, y, vx: -a.face * 0.3, vy: -0.6, life: 16, max: 16, color: Math.random() < 0.5 ? '#ff9a3d' : '#ff6475', size: 2, g: -0.02, drag: 0.95, kind: 0 }); break;
      case 't_rainbow': {
        const hues = ['#ff6475', '#ff9a3d', '#ffd65c', '#58e6a5', '#55ddf5', '#a77bff'];
        this.spawn({ x, y: a.y + PHYS.H - 6, vx: -a.face * 0.1, vy: 0, life: 20, max: 20, color: hues[Math.floor(this.time * 12) % hues.length], size: 2, g: 0, drag: 0.9, kind: 0 });
        break;
      }
    }
  }

  // ---------------------------------------------------------------- per-frame update

  /** Advance visual state by dt seconds. */
  update(dt: number) {
    this.time += dt;
    const k = Math.min(1, dt * 60);
    for (const a of this.actors.values()) {
      a.sx += (1 - a.sx) * Math.min(1, 0.22 * k);
      a.sy += (1 - a.sy) * Math.min(1, 0.22 * k);
      if (a.flash > 0) a.flash = Math.max(0, a.flash - dt * 4);
      // animation
      let anim: CharAnim;
      if (a.dead) anim = 'dead';
      else if (a.finished && a.grounded) anim = 'win';
      else if (!a.grounded) anim = a.vy < 0 ? 'jump' : 'fall';
      else if (Math.abs(a.vx) > 0.25) anim = 'run';
      else anim = 'idle';
      if (anim !== a.anim) { a.anim = anim; a.animT = 0; }
      const speedMul = anim === 'run' ? 0.55 + Math.abs(a.vx) / PHYS.MAX_RUN * 0.6 : 1;
      a.animT += dt * speedMul;
      // afterimages at high speed
      a.ghostT += dt;
      const fast = Math.abs(a.vx) > PHYS.MAX_RUN * 0.92 || a.vy < -6;
      const gap = a.dashing ? 0.016 : a.drafting ? 0.035 : Math.abs(a.vx) > PHYS.MAX_RUN * 1.3 ? 0.03 : 0.05;
      if ((fast || a.dashing || a.drafting) && !a.dead && a.ghostT > gap && (settings.get().afterimage || a.dashing || a.drafting)) {
        a.ghostT = 0;
        a.ghosts.push({ x: a.x, y: a.y, f: this.frameOf(a), flip: a.face < 0, life: 1 });
        if (a.ghosts.length > (a.dashing ? 7 : 4)) a.ghosts.shift();
      }
      if (a.dashing && !a.dead && Math.random() < 0.6 * k) {
        // speed lines
        this.spawn({ x: a.x + PHYS.W / 2 - a.face * (6 + Math.random() * 6), y: a.y + 2 + Math.random() * (PHYS.H - 4), vx: -a.face * 1.5, vy: 0, life: 8, max: 8, color: '#f2f5fa', size: 1, g: 0, drag: 0.9, kind: 0 });
      }
      if (a.drafting && !a.dead && Math.random() < 0.75 * k) {
        // slipstream wind lines: long cyan streaks streaming past the body
        const len = 3 + Math.floor(Math.random() * 4);
        const y = a.y - 2 + Math.random() * (PHYS.H + 4);
        for (let j = 0; j < len; j++) {
          this.spawn({ x: a.x + PHYS.W / 2 - a.face * (4 + Math.random() * 4 + j), y, vx: -a.face * 2.2, vy: 0, life: 10, max: 10, color: j === 0 ? '#ffffff' : '#7fe8ff', size: 1, g: 0, drag: 0.94, kind: 0 });
        }
      }
      for (const g of a.ghosts) g.life -= dt * 5;
      a.ghosts = a.ghosts.filter((g) => g.life > 0);
      for (let i = 0; i < Math.round(k); i++) this.trail(a);
    }
    for (const p of this.particles) {
      p.vy += p.g * k;
      p.vx *= Math.pow(p.drag, k);
      p.vy *= Math.pow(p.drag, k);
      p.x += p.vx * k;
      p.y += p.vy * k;
      p.life -= k;
    }
    this.particles = this.particles.filter((p) => p.life > 0);
    this.worldFx();
    if (this.swFlash > 0) this.swFlash = Math.max(0, this.swFlash - dt * 3);
    if (this.shakeT > 0) this.shakeT -= dt;
    if (this.flashT > 0) this.flashT -= dt;
    this.updateCamera(dt);
  }

  private updateCamera(dt: number) {
    const a = this.follow ? this.actors.get(this.follow) : null;
    if (!a) return;
    const look = Math.max(-1, Math.min(1, a.vx / PHYS.MAX_RUN)) * this.vw * 0.12;
    const tx = a.x + PHYS.W / 2 - this.vw * 0.42 + look;
    // falling well below the last foothold: look down so the landing is visible
    if (a.grounded || a.y < this.footY) this.footY = a.y;
    const drop = this.framing ? Math.min(this.vh * 0.17, Math.max(0, a.y - this.footY - TILE * 1.5) * 0.9) : 0;
    const ty = a.y + PHYS.H / 2 - this.vh * this.frameY() + drop;
    const k = 1 - Math.pow(0.0009, dt);
    const ky = 1 - Math.pow(drop > 0 ? 0.00005 : a.grounded || a.vy > 3 ? 0.002 : 0.08, dt);
    this.camX += (tx - this.camX) * k;
    if (this.portalCut) { this.portalCut = false; this.footY = a.y; this.camY = a.y + PHYS.H / 2 - this.vh * this.frameY(); }
    else this.camY += (ty - this.camY) * ky;
    this.clampCamera();
  }

  clampCamera() {
    const maxX = Math.max(0, this.level.pxW - this.vw);
    const maxY = Math.max(0, this.level.pxH + (this.tall ? Math.max(OVER_BOTTOM, this.vh * (1 - FRAME_Y_TALL)) : this.framing ? OVER_BOTTOM : 8) - this.vh);
    this.camX = Math.max(0, Math.min(maxX, this.camX));
    this.camY = Math.max(Math.min(this.framing ? -OVER_TOP : 0, this.level.pxH - this.vh), Math.min(maxY, this.camY));
  }

  private frameY() { return this.tall ? FRAME_Y_TALL : this.framing ? FRAME_Y : 0.55; }

  /** The camera can look past the map's top and bottom: carry solid walls, ceilings and ground on. */
  private drawBeyond(ctx: CanvasRenderingContext2D, cx: number, cy: number) {
    const L = this.level;
    const tx0 = Math.max(0, Math.floor(cx / TILE)), tx1 = Math.min(L.w - 1, Math.floor((cx + this.vw) / TILE));
    for (const [row, from, to] of [[0, Math.floor(cy / TILE), -1], [L.h - 1, L.h, Math.floor((cy + this.vh) / TILE)]] as const) {
      if (from > to) continue;
      for (let tx = tx0; tx <= tx1; tx++) {
        const t = L.get(tx, row);
        const wall = t === T.GROUND || t === T.BLOCK;
        const door = t === T.SW_RED || t === T.SW_BLUE || t === T.BEAT_A || t === T.BEAT_B || t === T.CRACKED;
        if (!wall && !(door && row === 0)) continue;
        const side = (x: number) => x < 0 || x >= L.w || L.get(x, row) === T.GROUND || L.get(x, row) === T.BLOCK;
        const mask = 5 | (side(tx + 1) ? 2 : 0) | (side(tx - 1) ? 8 : 0);
        // the map's own edge row is redrawn too, without its outline, so no seam shows
        for (let ty = row === 0 ? from : L.h - 1; ty <= (row === 0 ? 0 : to); ty++) {
          const x = tx * TILE - cx, y = ty * TILE - cy;
          if (door) { if (ty !== 0) this.drawGimmick(ctx, t, tx, x, y); continue; }
          if (ty === 0 && L.get(tx, 1) !== T.GROUND && L.get(tx, 1) !== T.BLOCK) continue;
          if (ty === L.h - 1 && L.get(tx, ty - 1) !== T.GROUND && L.get(tx, ty - 1) !== T.BLOCK) continue;
          const spr = getTileSprite(this.theme, t, mask, ((tx * 73856093) ^ (ty * 19349663)) & 255);
          if (spr) ctx.drawImage(spr, x, y);
        }
      }
    }
  }

  snapCamera() {
    const a = this.follow ? this.actors.get(this.follow) : null;
    if (!a) return;
    this.footY = a.y;
    this.camX = a.x + PHYS.W / 2 - this.vw * 0.42;
    this.camY = a.y + PHYS.H / 2 - this.vh * this.frameY();
    this.clampCamera();
  }

  private frameOf(a: Actor): HTMLCanvasElement {
    const n = CHAR_ANIM_FRAMES[a.anim];
    const f = a.anim === 'jump' || a.anim === 'fall' ? Math.min(n - 1, Math.floor(a.animT * CHAR_ANIM_FPS[a.anim])) : Math.floor(a.animT * CHAR_ANIM_FPS[a.anim]) % n;
    return getCharFrame(a.look, a.anim, f);
  }

  // ---------------------------------------------------------------- drawing

  private chunk(cx: number, cy: number): HTMLCanvasElement {
    const key = `${cx},${cy}`;
    let c = this.chunks.get(key);
    if (c) return c;
    c = document.createElement('canvas');
    c.width = CHUNK * TILE;
    c.height = CHUNK * TILE;
    const g = c.getContext('2d')!;
    g.imageSmoothingEnabled = false;
    const L = this.level;
    const get = (x: number, y: number) => L.get(x, y);
    for (let ty = cy * CHUNK; ty < Math.min(L.h, (cy + 1) * CHUNK); ty++) {
      for (let tx = cx * CHUNK; tx < Math.min(L.w, (cx + 1) * CHUNK); tx++) {
        const t = L.tiles[ty * L.w + tx];
        if (!t || t === T.CHECKPOINT || t === T.FINISH || t === T.JUMP_PAD || IS_ANIM[t]) continue;
        const mask = computeMask(get, L.w, L.h, tx, ty);
        const variant = ((tx * 73856093) ^ (ty * 19349663)) & 255;
        const spr = getTileSprite(this.theme, t, mask, variant);
        if (spr) g.drawImage(spr, (tx - cx * CHUNK) * TILE + (16 - spr.width) / 2, (ty - cy * CHUNK) * TILE + 16 - spr.height);
      }
    }
    this.chunks.set(key, c);
    return c;
  }

  /** Render a frame. `extra` lets editors draw overlays in world space. */
  render(extra?: (ctx: CanvasRenderingContext2D, camX: number, camY: number) => void) {
    const ctx = this.bctx;
    let sx = 0, sy = 0;
    if (this.shakeT > 0) {
      const m = this.shakeMag * Math.min(1, this.shakeT * 8);
      sx = Math.round((Math.random() * 2 - 1) * m);
      sy = Math.round((Math.random() * 2 - 1) * m);
    }
    const cx = Math.round(this.camX) + sx, cy = Math.round(this.camY) + sy;
    drawBackground(ctx, this.theme, cx, cy, this.vw, this.vh, this.time);

    // tiles
    const L = this.level;
    const c0 = Math.floor(cx / (CHUNK * TILE)), c1 = Math.floor((cx + this.vw) / (CHUNK * TILE));
    const r0 = Math.floor(cy / (CHUNK * TILE)), r1 = Math.floor((cy + this.vh) / (CHUNK * TILE));
    for (let ccy = Math.max(0, r0); ccy <= r1; ccy++) {
      for (let ccx = Math.max(0, c0); ccx <= c1; ccx++) {
        if (ccx * CHUNK >= L.w || ccy * CHUNK >= L.h) continue;
        ctx.drawImage(this.chunk(ccx, ccy), ccx * CHUNK * TILE - cx, ccy * CHUNK * TILE - cy);
      }
    }
    if (this.framing && this.follow) this.drawBeyond(ctx, cx, cy);
    // animated tiles in view
    const tx0 = Math.max(0, Math.floor(cx / TILE)), tx1 = Math.min(L.w - 1, Math.floor((cx + this.vw) / TILE));
    const ty0 = Math.max(0, Math.floor(cy / TILE)), ty1 = Math.min(L.h - 1, Math.floor((cy + this.vh) / TILE));
    const fframe = Math.floor(this.time * 10);
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const idx = ty * L.w + tx;
        const t = L.tiles[idx];
        if (t === T.FINISH) ctx.drawImage(getFinishSprite(fframe + ty), tx * TILE - cx, ty * TILE - cy);
        else if (t === T.CHECKPOINT) {
          const active = idx === this.activeCheckpoint;
          const spr = getCheckpointSprite(this.theme, active, Math.floor(this.time * 8));
          ctx.drawImage(spr, tx * TILE - cx, (ty + 1) * TILE - spr.height - cy);
        } else if (t === T.JUMP_PAD) {
          const hit = this.padHits.get(idx);
          const age = hit === undefined ? 1 : this.time - hit;
          const sq = age < 0.25 ? 1 - age / 0.25 : 0;
          ctx.drawImage(getPadSprite(this.theme, sq), tx * TILE - cx, ty * TILE - cy);
        } else if (IS_ANIM[t]) this.drawGimmick(ctx, t, idx, tx * TILE - cx, ty * TILE - cy);
      }
    }
    // movers
    for (const m of L.movers) {
      const p = moverPos(m, this.tick);
      const x = Math.round(p.x) - cx, y = Math.round(p.y) - cy;
      if (x > this.vw || x + m.w * TILE < 0 || y > this.vh + 16 || y < -16) continue;
      drawMover(ctx, this.theme, x, y, m.w);
    }

    // actors: others first, self on top
    const list = [...this.actors.values()].sort((a, b) => Number(a.self) - Number(b.self));
    for (const a of list) this.drawActor(ctx, a, cx, cy);
    this.drawDashPip(ctx, cx, cy);
    this.drawDraftGauge(ctx, cx, cy);

    // particles
    for (const p of this.particles) {
      const a = Math.max(0, Math.min(1, p.life / (p.max * 0.5)));
      if (a <= 0) continue;
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      const x = Math.round(p.x) - cx, y = Math.round(p.y) - cy;
      if (p.kind === 1) {
        const r = Math.round((1 - p.life / p.max) * 10 + (p.size > 1 ? 1 : 2));
        ctx.fillRect(x - r, y, 1, 1); ctx.fillRect(x + r, y, 1, 1); ctx.fillRect(x, y - r, 1, 1); ctx.fillRect(x, y + r, 1, 1);
        const d = Math.round(r * 0.7);
        ctx.fillRect(x - d, y - d, 1, 1); ctx.fillRect(x + d, y - d, 1, 1); ctx.fillRect(x - d, y + d, 1, 1); ctx.fillRect(x + d, y + d, 1, 1);
      } else if (p.kind === 2) {
        ctx.fillRect(x, y, 1, 1);
        if (p.life > p.max * 0.5) { ctx.fillRect(x - 1, y, 3, 1); ctx.fillRect(x, y - 1, 1, 3); }
      } else ctx.fillRect(x, y, p.size, p.size);
    }
    ctx.globalAlpha = 1;

    if (this.showNames) for (const a of list) this.drawName(ctx, a, cx, cy);
    extra?.(ctx, cx, cy);

    if (this.swFlash > 0 && settings.get().flash) {
      ctx.globalAlpha = this.swFlash * 0.12;
      ctx.fillStyle = (this.world?.sw ?? 0) ? '#55a8ff' : '#ff6475';
      ctx.fillRect(0, 0, this.vw, this.vh);
      ctx.globalAlpha = 1;
    }
    if (this.flashT > 0) {
      ctx.globalAlpha = Math.min(0.35, this.flashT * 2);
      ctx.fillStyle = this.flashColor;
      ctx.fillRect(0, 0, this.vw, this.vh);
      ctx.globalAlpha = 1;
    }
    this.ctx.drawImage(this.buf, 0, 0, this.vw * this.scale, this.vh * this.scale);
  }

  /** Small diamond over the followed player: filled = RUSH dash ready, hollow = used. */
  private drawDashPip(ctx: CanvasRenderingContext2D, cx: number, cy: number) {
    const w = this.world;
    if (!w || w.dead > 0 || w.finished) return;
    const has = (w.dash ?? 0) > 0;
    if (!has && this.dashCap <= 0) return;
    const a = this.follow ? this.actors.get(this.follow) : undefined;
    if (!a) return;
    const x = Math.round(a.x + PHYS.W / 2) - cx, y = Math.round(a.y) - cy - (this.showNames ? 17 : 7);
    const pts = [[0, -3], [-1, -2], [1, -2], [-2, -1], [2, -1], [-3, 0], [3, 0], [-2, 1], [2, 1], [-1, 2], [1, 2], [0, 3]];
    ctx.fillStyle = '#1a1030';
    for (const [dx, dy] of pts) ctx.fillRect(x + dx - 1, y + dy, 3, 1);
    ctx.fillStyle = has ? '#5cf0ff' : '#6b6488';
    for (const [dx, dy] of pts) ctx.fillRect(x + dx, y + dy, 1, 1);
    if (has) {
      ctx.fillRect(x - 1, y - 1, 3, 3);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x - 1, y - 1, 1, 1);
    }
  }

  /** Slipstream gauge: a pixel arc around the followed player that fills while drafting. */
  private drawDraftGauge(ctx: CanvasRenderingContext2D, cx: number, cy: number) {
    const w = this.world;
    if (!w || w.dead > 0 || w.finished) return;
    // charging: fills up; boosted: the arc drains over the boost
    const g = w.draftT > 0 ? w.draftT / DRAFT.TICKS : (w.draftG ?? 0) / DRAFT.FULL;
    if (g <= 0) return;
    const a = this.follow ? this.actors.get(this.follow) : undefined;
    if (!a) return;
    const ox = Math.round(a.x + PHYS.W / 2) - cx, oy = Math.round(a.y + PHYS.H / 2) - cy;
    const N = 28, R = 12;
    const lit = Math.round(g * N);
    const boost = w.draftT > 0;
    const pulse = boost ? (Math.floor(this.time * 12) % 2 === 0) : g > 0.85 && Math.floor(this.time * 10) % 2 === 0;
    for (let i = 0; i < N; i++) {
      // clockwise from the top
      const ang = -Math.PI / 2 + (i / N) * Math.PI * 2;
      const px = ox + Math.round(Math.cos(ang) * R), py = oy + Math.round(Math.sin(ang) * R);
      if (i < lit) {
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = boost ? (pulse ? '#ffffff' : '#7fe8ff') : pulse ? '#ffffff' : '#5cf0ff';
      } else {
        ctx.globalAlpha = 0.35;
        ctx.fillStyle = '#1a1030';
      }
      ctx.fillRect(px, py, 1, 1);
    }
    ctx.globalAlpha = 1;
  }

  private drawActor(ctx: CanvasRenderingContext2D, a: Actor, cx: number, cy: number) {
    const alpha = a.self ? 1 : 0.62;
    for (const g of a.ghosts) {
      ctx.globalAlpha = g.life * (a.dashing ? 0.5 : 0.3) * alpha;
      this.blitChar(ctx, g.f, Math.round(g.x + PHYS.W / 2) - cx, Math.round(g.y + PHYS.H) - cy, 1, 1, g.flip);
    }
    ctx.globalAlpha = alpha;
    const f = this.frameOf(a);
    this.blitChar(ctx, f, Math.round(a.x + PHYS.W / 2) - cx, Math.round(a.y + PHYS.H) - cy, a.sx, a.sy, a.face < 0);
    if (a.flash > 0) {
      ctx.globalAlpha = a.flash;
      ctx.globalCompositeOperation = 'lighter';
      this.blitChar(ctx, f, Math.round(a.x + PHYS.W / 2) - cx, Math.round(a.y + PHYS.H) - cy, a.sx, a.sy, a.face < 0);
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.globalAlpha = 1;
  }

  /** Draw a character frame with feet anchored at (fx, fy) and integer-rounded squash/stretch. */
  private blitChar(ctx: CanvasRenderingContext2D, f: HTMLCanvasElement, fx: number, fy: number, sx: number, sy: number, flip: boolean) {
    const w = Math.max(8, Math.round(CHAR_W * sx));
    const h = Math.max(8, Math.round(CHAR_H * sy));
    const x = fx - Math.round(w / 2);
    const y = fy - h;
    if (flip) {
      ctx.save();
      ctx.translate(x + w, y);
      ctx.scale(-1, 1);
      ctx.drawImage(f, 0, 0, w, h);
      ctx.restore();
    } else ctx.drawImage(f, x, y, w, h);
  }

  private drawName(ctx: CanvasRenderingContext2D, a: Actor, cx: number, cy: number) {
    if (!a.name || (a.self && this.actors.size === 1)) return;
    const x = Math.round(a.x + PHYS.W / 2) - cx;
    const y = Math.round(a.y) - cy - 14;
    if (x < -40 || x > this.vw + 40 || y < -10 || y > this.vh + 10) return;
    ctx.font = '8px Galmuri7, monospace';
    ctx.textBaseline = 'top';
    const label = a.rank ? `${a.rank}등 ${a.name}` : a.name;
    const mark = isOfficialAccount(a.id) ? 10 : 0; // room for the official check mark
    const w = Math.ceil(ctx.measureText(label).width) + 4 + mark;
    ctx.globalAlpha = a.self ? 0.9 : 0.75;
    ctx.fillStyle = '#101522';
    ctx.fillRect(x - Math.round(w / 2), y - 1, w, 9);
    ctx.fillStyle = a.self ? '#ffd65c' : '#f2f5fa';
    ctx.fillText(label, x - Math.round(w / 2) + 2, y);
    if (mark) {
      const mx = x - Math.round(w / 2) + w - 9;
      ctx.fillStyle = '#55ddf5';
      ctx.fillRect(mx, y - 1, 9, 9);
      ctx.fillStyle = '#0b1626';
      for (const [px, py] of [[1, 3], [2, 4], [3, 5], [4, 4], [5, 3], [6, 2], [7, 1]]) ctx.fillRect(mx + px, y - 1 + py, 1, 2);
    }
    ctx.globalAlpha = 1;
  }

  // ---------------------------------------------------------------- gimmicks

  /** Visual state of a gimmick tile for the followed player (default look without a world). */
  private gimmickLook(t: number, idx: number): GimmickLook {
    const w = this.world;
    const frame = Math.floor(this.time * 10);
    const look: GimmickLook = { on: true, warn: false, frame, sw: w ? w.sw : 0 };
    if (!w) {
      if (t === T.BEAT_A || t === T.BEAT_B) {
        // editor / previews: show the live beat if a race tick is running, otherwise both solid
        if (this.tick > 0) {
          look.on = beatPhase(this.tick) === (t === T.BEAT_A ? 0 : 1);
          look.warn = beatLeft(this.tick) <= PHYS.BEAT_WARN;
        }
      }
      return look;
    }
    switch (t) {
      case T.CRUMBLE: {
        look.on = !isGone(w, idx);
        look.warn = crumbleAt(w, idx) >= 0;
        break;
      }
      case T.CRACKED:
      case T.DASH_ORB:
        look.on = !isGone(w, idx);
        break;
      case T.SW_RED: look.on = w.sw === 0; break;
      case T.SW_BLUE: look.on = w.sw === 1; break;
      case T.SWITCH: look.warn = w.swCd > PHYS.SWITCH_CD - 6; break;
      case T.BEAT_A:
      case T.BEAT_B:
        look.on = beatPhase(this.tick) === (t === T.BEAT_A ? 0 : 1);
        look.warn = beatLeft(this.tick) <= PHYS.BEAT_WARN;
        break;
    }
    return look;
  }

  private drawGimmick(ctx: CanvasRenderingContext2D, t: number, idx: number, x: number, y: number) {
    const look = this.gimmickLook(t, idx);
    let dx = 0, dy = 0;
    if (t === T.CRUMBLE && look.warn) {
      const f = Math.floor(this.time * 30);
      dx = (f & 1) ? 1 : -1;
      dy = (f & 2) ? 1 : 0;
    } else if (t === T.DASH_ORB && look.on) {
      const ph = (this.time * 2 + (idx % 7) * 0.13) % 1;
      dy = ph < 0.5 ? -1 : 0;
      if (ph > 0.25 && ph < 0.75) dy -= 1;
    } else if (t === T.SWITCH && look.warn) {
      dy = -1;
    }
    const spr = getGimmickSprite(this.theme, t, look);
    if (spr) ctx.drawImage(spr, x + dx, y + dy);
    else if ((t === T.CRUMBLE || t === T.CRACKED) && this.world) {
      // faint outline where a crumble block will come back
      if (t === T.CRUMBLE) {
        ctx.globalAlpha = 0.25;
        ctx.fillStyle = '#f2f5fa';
        for (let i = 0; i < 16; i += 4) { ctx.fillRect(x + i, y, 2, 1); ctx.fillRect(x + i, y + 15, 2, 1); ctx.fillRect(x, y + i, 1, 2); ctx.fillRect(x + 15, y + i, 1, 2); }
        ctx.globalAlpha = 1;
      }
    }
  }

  /** Particles for tiles that just vanished from the followed player's world. */
  private worldFx() {
    const w = this.world;
    if (w !== this.seenWorld) { this.seenWorld = w; this.seenGone.clear(); if (w) for (let i = 0; i < w.gone.length; i += 2) this.seenGone.add(w.gone[i]); return; }
    if (!w) return;
    const now = new Set<number>();
    for (let i = 0; i < w.gone.length; i += 2) now.add(w.gone[i]);
    const L = this.level;
    for (const idx of now) {
      if (this.seenGone.has(idx)) continue;
      const t = L.tiles[idx];
      const px = (idx % L.w) * TILE + 8, py = Math.floor(idx / L.w) * TILE + 8;
      if (t === T.CRACKED) {
        this.burst(px, py, 16, themeInfo(this.theme).dust, { spread: 2.6, up: 2, life: 30, g: 0.14 });
        this.burst(px, py, 6, '#ffd65c', { spread: 2, up: 1.5, life: 16, kind: 2 });
      } else if (t === T.CRUMBLE) {
        this.burst(px, py, 12, themeInfo(this.theme).dust, { spread: 1, up: 0.2, life: 34, g: 0.12 });
      } else if (t === T.DASH_ORB) {
        this.burst(px, py, 10, '#7fe8ff', { spread: 1.6, up: 1.6, life: 22, kind: 2 });
      }
    }
    this.seenGone = now;
  }

  /** World coordinates of a client-space point (for editors). */
  toWorld(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * this.vw;
    const py = ((clientY - r.top) / r.height) * this.vh;
    return { x: px + Math.round(this.camX), y: py + Math.round(this.camY) };
  }
}

export function isDeco(id: number) { return IS_DECO[id] === 1; }
