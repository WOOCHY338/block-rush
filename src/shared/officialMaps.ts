// Official maps shipped with the game (seeded into the DB and available offline).
// Built with a tiny level-building DSL so geometry stays consistent and easy to tweak.
import { T } from './tiles.ts';
import { encodeTiles, type MapData, type MapSettings, type Mover } from './map.ts';

class Builder {
  readonly w: number;
  readonly h: number;
  readonly t: Uint8Array;
  readonly movers: Mover[] = [];
  constructor(w: number, h: number) {
    this.w = w; this.h = h; this.t = new Uint8Array(w * h);
  }
  set(x: number, y: number, id: number) {
    if (x >= 0 && x < this.w && y >= 0 && y < this.h) this.t[y * this.w + x] = id;
  }
  /** Solid ground from row `top` down to the bottom for columns [x0, x1). */
  ground(x0: number, x1: number, top: number, id: number = T.GROUND) {
    for (let x = x0; x < x1; x++) for (let y = top; y < this.h; y++) this.set(x, y, id);
  }
  rect(x0: number, y0: number, x1: number, y1: number, id: number) {
    for (let x = x0; x < x1; x++) for (let y = y0; y < y1; y++) this.set(x, y, id);
  }
  row(x0: number, x1: number, y: number, id: number) {
    for (let x = x0; x < x1; x++) this.set(x, y, id);
  }
  col(x: number, y0: number, y1: number, id: number) {
    for (let y = y0; y < y1; y++) this.set(x, y, id);
  }
  clear(x0: number, y0: number, x1: number, y1: number) {
    this.rect(x0, y0, x1, y1, T.EMPTY);
  }
  finish(x: number, groundTop: number, height = 7) {
    this.col(x, groundTop - height, groundTop, T.FINISH);
  }
  mover(x: number, y: number, w: number, axis: 'x' | 'y', dist: number, speed: number) {
    this.movers.push({ x, y, w, axis, dist, speed });
  }
  /** Scatter decorations on exposed ground tops with a deterministic pattern. */
  decorate(ids: number[], every = 3, seed = 7) {
    let s = seed;
    for (let x = 1; x < this.w - 1; x++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      if (s % every !== 0) continue;
      for (let y = 1; y < this.h; y++) {
        const here = this.t[y * this.w + x];
        if (here === T.GROUND && this.t[(y - 1) * this.w + x] === T.EMPTY) {
          this.set(x, y - 1, ids[(s >> 8) % ids.length]);
          break;
        }
        if (here !== T.EMPTY) break;
      }
    }
  }
  build(): MapData {
    return { v: 1, w: this.w, h: this.h, tiles: encodeTiles(this.t), movers: this.movers };
  }
}

export interface OfficialMap {
  id: string;
  settings: MapSettings;
  data: MapData;
}

const D = T;

function map1(): MapData {
  // 첫 질주 — tutorial-ish, readable, gaps never above 5.
  const b = new Builder(176, 24);
  const G = 19;
  b.ground(0, 15, G);
  b.set(3, G - 1, D.START);
  b.ground(18, 31, G);
  b.set(25, G - 1, D.SPIKE_UP);
  b.ground(31, 41, G - 2);
  b.set(36, G - 3, D.SPIKE_UP);
  b.ground(45, 58, G - 2);
  b.row(42, 44, G - 4, D.PLATFORM);
  b.set(47, G - 3, D.CHECKPOINT);
  b.ground(58, 73, G - 4);
  b.set(52, G - 3, D.SPIKE_UP);
  b.set(64, G - 5, D.SPIKE_UP);
  b.set(71, G - 5, D.JUMP_PAD);
  b.ground(78, 94, G - 6);
  b.set(84, G - 7, D.SPIKE_UP);
  b.set(85, G - 7, D.SPIKE_UP);
  b.ground(94, 112, G - 1);
  b.row(98, 105, G - 5, D.PLATFORM);
  b.row(98, 105, G - 2, D.SPIKE_UP);
  b.set(109, G - 2, D.CHECKPOINT);
  b.ground(117, 132, G - 1); // gap widened 4 -> 5
  b.rect(121, G - 3, 123, G - 1, D.BLOCK);
  b.rect(126, G - 5, 128, G - 1, D.BLOCK);
  b.ground(132, 176, G);
  b.set(137, G - 1, D.SPIKE_UP);
  b.set(143, G - 1, D.SPIKE_UP);
  b.set(148, G - 1, D.SPIKE_UP);
  b.finish(156, G);
  b.decorate([D.DECO_GRASS, D.DECO_FLOWER, D.DECO_GRASS, D.DECO_BUSH, D.DECO_ROCK], 3, 11);
  b.set(8, G - 1, D.DECO_SIGN);
  return b.build();
}

function map2(): MapData {
  // 버섯 동굴 — ceilings, low passages, one-way platforms.
  const b = new Builder(190, 26);
  const G = 21;
  b.rect(0, 0, 190, 3, D.GROUND); // ceiling
  b.ground(0, 22, G);
  b.set(3, G - 1, D.START);
  b.rect(14, 3, 22, 14, D.GROUND); // low ceiling chunk
  b.ground(26, 40, G - 1);
  b.set(33, G - 2, D.SPIKE_UP);
  b.set(34, G - 2, D.SPIKE_UP);
  b.rect(30, 3, 40, 13, D.GROUND);
  b.ground(44, 60, G);
  b.row(46, 50, G - 3, D.PLATFORM);
  b.row(52, 56, G - 6, D.PLATFORM);
  b.rect(46, G - 1, 58, G, D.SPIKE_UP);
  b.ground(58, 74, G - 8);
  b.set(64, G - 9, D.CHECKPOINT);
  b.rect(70, 3, 74, 7, D.GROUND);
  b.row(68, 72, 7, D.SPIKE_DOWN);
  b.ground(74, 90, G - 5);
  b.set(80, G - 6, D.SPIKE_UP);
  b.set(81, G - 6, D.SPIKE_UP);
  b.set(86, G - 6, D.SPIKE_UP);
  b.ground(90, 104, G);
  b.set(92, G - 1, D.JUMP_PAD);
  b.rect(96, G - 6, 104, G, D.GROUND);
  b.ground(104, 120, G - 8);
  b.set(110, G - 9, D.CHECKPOINT);
  b.ground(125, 128, G - 8); // narrower stepping stones
  b.ground(133, 136, G - 6);
  b.ground(140, 144, G - 4);
  b.rect(124, 3, 146, 6, D.GROUND);
  b.row(124, 146, 6, D.SPIKE_DOWN);
  b.ground(144, 190, G - 2);
  b.set(150, G - 3, D.SPIKE_UP);
  b.rect(156, G - 5, 158, G - 2, D.BLOCK);
  b.set(163, G - 3, D.SPIKE_UP);
  b.set(164, G - 3, D.SPIKE_UP);
  b.set(168, G - 3, D.SPIKE_UP);
  b.finish(172, G - 2);
  b.decorate([D.DECO_MUSHROOM, D.DECO_CRYSTAL, D.DECO_ROCK, D.DECO_MUSHROOM], 3, 5);
  return b.build();
}

function map3(): MapData {
  // 용암 계단 — moving platforms over long pits.
  const b = new Builder(200, 26);
  const G = 21;
  b.ground(0, 18, G);
  b.set(3, G - 1, D.START);
  b.ground(18, 30, G - 2);
  b.set(24, G - 3, D.SPIKE_UP);
  b.ground(30, 40, G - 4);
  b.mover(42, G - 4, 3, 'x', 6, 3);
  b.ground(54, 70, G - 4);
  b.row(54, 70, 25, D.GROUND);
  b.set(58, G - 5, D.CHECKPOINT);
  b.set(64, G - 5, D.SPIKE_UP);
  b.set(65, G - 5, D.SPIKE_UP);
  b.mover(72, G - 6, 3, 'y', -5, 2);
  b.ground(77, 92, G - 10);
  b.set(84, G - 11, D.SPIKE_UP);
  b.set(85, G - 11, D.SPIKE_UP);
  b.mover(93, G - 10, 2, 'x', 8, 4);
  b.ground(106, 120, G - 8);
  b.set(110, G - 9, D.CHECKPOINT);
  b.set(115, G - 9, D.SPIKE_UP);
  b.ground(125, 128, G - 6); // narrower pad ledge
  b.set(126, G - 7, D.JUMP_PAD);
  b.ground(134, 150, G - 11);
  b.set(143, G - 12, D.SPIKE_UP);
  b.mover(151, G - 11, 3, 'x', 7, 3);
  b.ground(164, 200, G - 4);
  b.set(170, G - 5, D.SPIKE_UP);
  b.rect(175, G - 6, 177, G - 4, D.BLOCK);
  b.set(180, G - 5, D.SPIKE_UP);
  b.finish(184, G - 4);
  // lava pits = spikes along the bottom
  for (let x = 0; x < 200; x++) {
    let open = true;
    for (let y = 0; y < 26; y++) if (b.t[y * 200 + x] === D.GROUND) { open = false; break; }
    if (open) b.set(x, 25, D.SPIKE_UP);
  }
  b.decorate([D.DECO_ROCK, D.DECO_CRYSTAL, D.DECO_GRASS], 4, 3);
  return b.build();
}

function map4(): MapData {
  // 얼음 협곡 — jump pads and vertical play.
  const b = new Builder(180, 30);
  const G = 25;
  b.ground(0, 16, G);
  b.set(3, G - 1, D.START);
  b.set(14, G - 1, D.JUMP_PAD);
  b.ground(20, 36, G - 7);
  b.set(26, G - 8, D.SPIKE_UP);
  b.set(31, G - 8, D.SPIKE_UP);
  b.ground(36, 44, G);
  b.set(41, G - 1, D.JUMP_PAD);
  b.ground(46, 62, G - 8);
  b.set(50, G - 9, D.CHECKPOINT);
  b.set(56, G - 9, D.SPIKE_UP);
  b.set(57, G - 9, D.SPIKE_UP);
  b.ground(62, 80, G - 4);
  b.row(64, 70, G - 7, D.PLATFORM);
  b.row(72, 78, G - 9, D.PLATFORM);
  b.row(64, 80, G - 5, D.SPIKE_UP);
  b.ground(80, 96, G - 11);
  b.set(88, G - 12, D.SPIKE_UP);
  b.set(92, G - 12, D.SPIKE_UP);
  b.ground(96, 110, G);
  b.set(98, G - 1, D.JUMP_PAD);
  b.set(104, G - 1, D.JUMP_PAD);
  b.rect(101, G - 9, 102, G, D.BLOCK);
  b.ground(110, 126, G - 8);
  b.set(114, G - 9, D.CHECKPOINT);
  b.set(120, G - 9, D.SPIKE_UP);
  b.ground(131, 134, G - 9); // narrower ice pillar
  b.ground(138, 142, G - 9);
  b.set(136, G - 2, D.SPIKE_UP);
  b.ground(134, 138, G - 1);
  b.ground(146, 180, G - 6);
  b.set(152, G - 7, D.SPIKE_UP);
  b.set(158, G - 7, D.SPIKE_UP);
  b.set(162, G - 7, D.SPIKE_UP);
  b.finish(166, G - 6);
  b.decorate([D.DECO_CRYSTAL, D.DECO_ROCK, D.DECO_GRASS], 4, 9);
  return b.build();
}

function map5(): MapData {
  // 공장 라인 — precise jumps, spikes, conveyor-like movers.
  const b = new Builder(210, 26);
  const G = 21;
  b.ground(0, 16, G);
  b.set(3, G - 1, D.START);
  b.rect(0, 0, 210, 2, D.BLOCK);
  b.ground(20, 26, G - 2, D.BLOCK);
  b.ground(30, 36, G - 4, D.BLOCK);
  b.ground(40, 46, G - 2, D.BLOCK);
  b.ground(46, 64, G);
  b.row(48, 62, G - 1, D.SPIKE_UP);
  b.row(49, 61, G - 5, D.PLATFORM);
  b.row(52, 58, 8, D.SPIKE_DOWN);
  b.rect(52, 2, 58, 8, D.BLOCK);
  b.ground(64, 74, G - 3);
  b.set(67, G - 4, D.CHECKPOINT);
  b.mover(75, G - 3, 2, 'x', 5, 4);
  b.mover(84, G - 6, 2, 'y', 4, 3);
  b.ground(88, 100, G - 7, D.BLOCK);
  b.set(94, G - 8, D.SPIKE_UP);
  b.ground(104, 108, G - 5, D.BLOCK);
  b.ground(112, 116, G - 3, D.BLOCK);
  b.ground(120, 134, G - 3);
  b.set(124, G - 4, D.CHECKPOINT);
  b.set(128, G - 4, D.SPIKE_UP);
    b.rect(136, 2, 140, G - 10, D.BLOCK);
  b.row(136, 140, G - 10, D.SPIKE_DOWN);
  b.ground(140, 152, G - 5, D.BLOCK);
  b.mover(153, G - 5, 3, 'x', 6, 5);
  b.ground(165, 210, G - 2);
  b.set(170, G - 3, D.SPIKE_UP);
  b.set(171, G - 3, D.SPIKE_UP);
  b.rect(176, G - 5, 178, G - 2, D.BLOCK);
  b.set(182, G - 3, D.SPIKE_UP);
  b.finish(190, G - 2);
  for (let x = 0; x < 210; x++) {
    let open = true;
    for (let y = 2; y < 26; y++) if (b.t[y * 210 + x] !== D.EMPTY) { open = false; break; }
    if (open) b.set(x, 25, D.SPIKE_UP);
  }
  b.decorate([D.DECO_LAMP, D.DECO_ROCK, D.DECO_SIGN], 5, 13);
  return b.build();
}

function map6(): MapData {
  // 별빛 질주 — double jump enabled, floaty islands.
  const b = new Builder(200, 26);
  const G = 21;
  b.ground(0, 16, G);
  b.set(3, G - 1, D.START);
  b.ground(22, 28, G - 3);
  b.set(27, G - 4, D.SPIKE_UP);
  b.ground(34, 40, G - 6);
  b.ground(47, 53, G - 3);
  b.set(50, G - 4, D.CHECKPOINT);
  b.ground(60, 66, G - 7);
  b.set(63, G - 8, D.SPIKE_UP);
  b.ground(72, 76, G - 9);
  b.ground(83, 100, G - 5);
  b.set(88, G - 6, D.SPIKE_UP);
  b.set(94, G - 6, D.SPIKE_UP);
  b.set(99, G - 6, D.SPIKE_UP);
  b.ground(106, 112, G - 8);
  b.set(108, G - 9, D.CHECKPOINT);
  b.ground(119, 123, G - 4);
  b.set(121, G - 5, D.JUMP_PAD);
  b.ground(128, 140, G - 11);
  b.set(134, G - 12, D.SPIKE_UP);
  b.ground(146, 150, G - 10);
  b.ground(156, 200, G - 6);
  b.set(162, G - 7, D.SPIKE_UP);
  b.set(168, G - 7, D.SPIKE_UP);
  b.set(173, G - 7, D.SPIKE_UP);
  b.finish(178, G - 6);
  b.decorate([D.DECO_GRASS, D.DECO_FLOWER, D.DECO_LAMP, D.DECO_BUSH], 3, 21);
  return b.build();
}

function map7(): MapData {
  // 8인 난투 — short sprint for quick rounds.
  const b = new Builder(120, 22);
  const G = 18;
  b.ground(0, 20, G);
  b.set(3, G - 1, D.START);
  b.set(14, G - 1, D.SPIKE_UP);
  b.ground(23, 40, G - 2);
  b.row(28, 34, G - 3, D.SPIKE_UP);
  b.row(27, 35, G - 5, D.PLATFORM);
  b.ground(43, 60, G);
  b.set(48, G - 1, D.SPIKE_UP);
  b.set(52, G - 1, D.JUMP_PAD);
  b.rect(55, G - 6, 57, G, D.BLOCK);
  b.ground(60, 80, G - 3);
  b.set(64, G - 4, D.CHECKPOINT);
  b.set(70, G - 4, D.SPIKE_UP);
  b.set(71, G - 4, D.SPIKE_UP);
  b.ground(85, 120, G); // gap widened 4 -> 5
  b.rect(90, G - 2, 92, G, D.BLOCK);
  b.set(96, G - 1, D.SPIKE_UP);
  b.set(97, G - 1, D.SPIKE_UP);
  b.finish(104, G);
  b.decorate([D.DECO_GRASS, D.DECO_FLOWER, D.DECO_BUSH], 3, 4);
  return b.build();
}


/** Spikes on the bottom row under every fully open column (visual "lava" for pits). */
function pitSpikes(b: Builder, from = 0) {
  for (let x = 0; x < b.w; x++) {
    let open = true;
    for (let y = from; y < b.h; y++) if (b.t[y * b.w + x] !== D.EMPTY) { open = false; break; }
    if (open) b.set(x, b.h - 1, D.SPIKE_UP);
  }
}

function map8(): MapData {
  // 러시 입문 — RUSH dash tutorial: cracked walls, dash gaps, boost panel, orb chain, conveyors.
  const b = new Builder(200, 24);
  const G = 19;
  b.ground(0, 26, G);
  b.set(3, G - 1, D.START);
  b.set(7, G - 1, D.DECO_SIGN);
  b.rect(18, G - 7, 20, G, D.CRACKED); // dash through the wall
  b.set(24, G - 1, D.CHECKPOINT);
  b.ground(26, 34, G);
  // a gap too wide to jump: dash (or dash-jump)
  b.ground(45, 60, G);
  b.set(47, G - 1, D.CHECKPOINT);
  b.set(52, G - 1, D.BOOST_R);
  // boost-panel long jump
  b.ground(72, 90, G - 1);
  b.set(76, G - 2, D.CHECKPOINT);
  b.set(84, G - 2, D.SPIKE_UP);
  b.set(85, G - 2, D.SPIKE_UP);
  // orb chain over a long pit
  b.set(99, G - 4, D.DASH_ORB);
  b.set(108, G - 4, D.DASH_ORB);
  b.ground(116, 146, G);
  b.set(118, G - 1, D.CHECKPOINT);
  b.row(122, 134, G, D.CONVEYOR_R);
  b.set(128, G - 1, D.SPIKE_UP);
  b.set(132, G - 1, D.SPIKE_UP);
  // low door: dash through the cracked bottom
  b.rect(140, 0, 142, G - 2, D.BLOCK);
  b.rect(140, G - 2, 142, G, D.CRACKED);
  b.ground(146, 200, G);
  b.row(150, 156, G, D.CONVEYOR_L);
  b.set(160, G - 1, D.SPIKE_UP);
  b.set(166, G - 1, D.SPIKE_UP);
  b.finish(172, G);
  pitSpikes(b);
  b.decorate([D.DECO_GRASS, D.DECO_FLOWER, D.DECO_GRASS, D.DECO_BUSH], 3, 31);
  return b.build();
}

function map9(): MapData {
  // 스위치 공장 — ON/OFF switches, colour blocks, beat blocks and conveyors.
  const b = new Builder(210, 26);
  const G = 21;
  b.rect(0, 0, 210, 2, D.BLOCK); // ceiling
  b.ground(0, 22, G);
  b.set(3, G - 1, D.START);
  b.set(12, G - 4, D.SWITCH); // bonk it: red -> blue
  b.rect(20, 2, 22, G, D.SW_RED); // red wall, passable once blue is on
  b.ground(22, 26, G);
  b.row(26, 38, G, D.SW_BLUE); // blue bridge over the pit
  b.ground(38, 46, G);
  b.set(39, G - 1, D.CHECKPOINT);
  b.set(43, G - 1, D.SWITCH); // land on it: blue -> red
  b.ground(44, 46, G);
  b.row(46, 58, G, D.SW_RED); // red bridge
  b.row(46, 58, G - 4, D.SW_BLUE);
  b.ground(58, 64, G);
  b.set(60, G - 1, D.CHECKPOINT);
  // beat gates: the wall opens exactly when the floor behind it appears — go on the beat!
  b.rect(64, 2, 65, G, D.BEAT_A);
  b.row(65, 76, G, D.BEAT_B);
  b.ground(76, 78, G);
  b.rect(77, 2, 78, G, D.BEAT_B);
  b.row(78, 88, G, D.BEAT_A);
  b.ground(88, 124, G);
  b.set(92, G - 1, D.CHECKPOINT);
  b.row(96, 110, G, D.CONVEYOR_L);
  b.set(102, G - 1, D.SPIKE_UP);
  b.row(112, 122, G, D.CONVEYOR_R);
  b.set(117, G - 1, D.SPIKE_UP);
  // stairs up to the last switch, guarded by a beat gate
  b.ground(124, 131, G - 2, D.BLOCK);
  b.ground(131, 136, G - 4, D.BLOCK);
  b.rect(133, 2, 134, G - 4, D.BEAT_A);
  b.ground(136, 160, G - 5);
  b.set(138, G - 6, D.CHECKPOINT);
  b.set(144, G - 9, D.SWITCH); // red -> blue again
  b.rect(150, 2, 152, G - 5, D.SW_RED);
  b.ground(152, 210, G - 5);
  b.row(158, 164, G - 6, D.SPIKE_UP);
  b.row(157, 165, G - 8, D.SW_BLUE);
  b.finish(184, G - 5);
  pitSpikes(b, 2);
  b.decorate([D.DECO_LAMP, D.DECO_ROCK, D.DECO_SIGN], 5, 17);
  return b.build();
}

function map10(): MapData {
  // 포털 동굴 — crumbling bridges and portal shortcuts through solid rock.
  const b = new Builder(200, 26);
  const G = 21;
  b.rect(0, 0, 200, 3, D.GROUND); // ceiling
  b.ground(0, 20, G);
  b.set(3, G - 1, D.START);
  b.row(20, 34, G, D.CRUMBLE); // keep running!
  b.ground(34, 46, G);
  b.set(36, G - 1, D.CHECKPOINT);
  b.set(40, G - 1, D.SPIKE_UP);
  b.set(43, G - 1, D.PORTAL_A);
  b.rect(46, 3, 52, G, D.GROUND); // solid rock: only the portal goes through
  b.ground(52, 66, G);
  b.set(54, G - 1, D.PORTAL_A);
  b.set(60, G - 1, D.CHECKPOINT);
  b.set(64, G - 1, D.PORTAL_B);
  b.rect(66, 3, 72, G, D.GROUND);
  // high ledge reached through the purple portal
  b.ground(80, 90, G - 8);
  b.set(82, G - 9, D.PORTAL_B);
  b.set(86, G - 9, D.CHECKPOINT);
  // crumbling stairs down
  b.row(92, 95, G - 6, D.CRUMBLE);
  b.row(98, 101, G - 4, D.CRUMBLE);
  b.row(104, 107, G - 2, D.CRUMBLE);
  b.ground(110, 130, G);
  b.set(112, G - 1, D.CHECKPOINT);
  b.set(118, G - 1, D.SPIKE_UP);
  b.set(121, G - 1, D.SPIKE_UP);
  b.set(126, G - 1, D.PORTAL_A);
  b.rect(130, 3, 134, G, D.GROUND);
  b.ground(134, 150, G);
  b.set(136, G - 1, D.PORTAL_A);
  b.row(150, 164, G, D.CRUMBLE);
  b.row(154, 160, 3, D.SPIKE_DOWN);
  b.ground(164, 200, G);
  b.set(170, G - 1, D.SPIKE_UP);
  b.set(175, G - 1, D.SPIKE_UP);
  b.set(176, G - 1, D.SPIKE_UP);
  b.finish(182, G);
  pitSpikes(b, 3);
  b.decorate([D.DECO_MUSHROOM, D.DECO_CRYSTAL, D.DECO_ROCK], 3, 29);
  return b.build();
}

function map11(): MapData {
  // 러시 아워 — hard mixed course: every gimmick, one dash charge, no mercy.
  const b = new Builder(240, 26);
  const G = 21;
  b.ground(0, 18, G);
  b.set(3, G - 1, D.START);
  b.set(14, G - 1, D.BOOST_R);
  b.ground(30, 40, G - 2);
  b.rect(36, G - 9, 38, G - 2, D.CRACKED);
  b.ground(40, 48, G - 2);
  b.set(42, G - 3, D.CHECKPOINT);
  // orb + dash over a pit with a spike ceiling
  b.set(54, G - 5, D.DASH_ORB);
  b.row(50, 62, G - 9, D.SPIKE_DOWN);
  b.rect(50, 0, 62, G - 9, D.GROUND);
  b.ground(66, 80, G - 2);
  b.set(68, G - 3, D.CHECKPOINT);
  b.set(74, G - 6, D.SWITCH);
  b.rect(78, 0, 80, G - 2, D.SW_RED);
  b.row(80, 92, G - 2, D.SW_BLUE);
  b.ground(92, 100, G - 2);
  b.set(94, G - 3, D.CHECKPOINT);
  b.set(98, G - 3, D.SPIKE_UP);
  // beat blocks + crumble
  b.row(102, 106, G - 3, D.BEAT_B);
  b.row(108, 112, G - 5, D.BEAT_A);
  b.row(114, 120, G - 4, D.CRUMBLE);
  b.ground(122, 140, G - 4);
  b.set(124, G - 5, D.CHECKPOINT);
  b.set(128, G - 5, D.SPIKE_UP);
  b.set(132, G - 5, D.PORTAL_B);
  b.rect(138, 0, 140, G - 4, D.GROUND);
  b.ground(150, 170, G - 1);
  b.set(152, G - 2, D.PORTAL_B);
  b.set(156, G - 2, D.CHECKPOINT);
  b.row(160, 170, G - 1, D.CONVEYOR_L);
  b.set(165, G - 2, D.SPIKE_UP);
  b.ground(170, 176, G - 1);
  b.set(172, G - 2, D.BOOST_R);
  b.ground(189, 240, G - 3);
  b.rect(200, G - 9, 202, G - 3, D.CRACKED);
  b.set(193, G - 4, D.CHECKPOINT);
  b.set(208, G - 4, D.SPIKE_UP);
  b.set(209, G - 4, D.SPIKE_UP);
  b.set(214, G - 4, D.SPIKE_UP);
  b.finish(220, G - 3);
  pitSpikes(b);
  b.decorate([D.DECO_ROCK, D.DECO_CRYSTAL], 4, 41);
  return b.build();
}

export const OFFICIAL_MAPS: OfficialMap[] = [
  { id: 'off-first-dash', settings: { name: '첫 질주', description: '기본 조작을 익히기 좋은 초원 코스. 점프 발판과 체크포인트를 경험해 보세요.', difficulty: 1, theme: 'meadow', bgm: 'breeze', airJumps: 0, dashes: 0 }, data: map1() },
  { id: 'off-brawl-8', settings: { name: '8인 난투', description: '짧고 굵은 스프린트. 빠르게 한 판 붙고 싶을 때.', difficulty: 1, theme: 'meadow', bgm: 'rush', airJumps: 0, dashes: 0 }, data: map7() },
  { id: 'off-mushroom-cave', settings: { name: '버섯 동굴', description: '낮은 천장과 매달린 가시를 조심하세요. 발판 위로 뛰어오르는 루트가 핵심.', difficulty: 2, theme: 'cave', bgm: 'twilight', airJumps: 0, dashes: 0 }, data: map2() },
  { id: 'off-starlight', settings: { name: '별빛 질주', description: '공중 점프가 허용되는 밤하늘 코스. 떠 있는 섬을 건너 결승선까지.', difficulty: 2, theme: 'night', bgm: 'twilight', airJumps: 1, dashes: 0 }, data: map6() },
  { id: 'off-lava-steps', settings: { name: '용암 계단', description: '움직이는 발판의 타이밍을 읽어야 하는 화산 코스.', difficulty: 3, theme: 'volcano', bgm: 'drive', airJumps: 0, dashes: 0 }, data: map3() },
  { id: 'off-ice-canyon', settings: { name: '얼음 협곡', description: '점프 발판으로 협곡을 오르내리는 수직 코스.', difficulty: 3, theme: 'ice', bgm: 'breeze', airJumps: 0, dashes: 0 }, data: map4() },
  { id: 'off-factory-line', settings: { name: '공장 라인', description: '정밀한 점프와 가시 회피. 실수 한 번이 순위를 바꿉니다.', difficulty: 4, theme: 'factory', bgm: 'drive', airJumps: 0, dashes: 0 }, data: map5() },
  { id: 'off-rush-intro', settings: { name: '러시 입문', description: 'Shift로 러시 대시! 금간 벽을 부수고, 대시 패널과 러시 오브로 넓은 구멍을 건너 보세요.', difficulty: 2, theme: 'meadow', bgm: 'rush', airJumps: 0, dashes: 1 }, data: map8() },
  { id: 'off-switch-factory', settings: { name: '스위치 공장', description: 'ON/OFF 스위치로 빨강·파랑 블록을 바꾸고, 박자에 맞춰 비트 블록을 건너는 퍼즐 공장.', difficulty: 3, theme: 'factory', bgm: 'drive', airJumps: 0, dashes: 0 }, data: map9() },
  { id: 'off-portal-cave', settings: { name: '포털 동굴', description: '무너지는 다리를 멈추지 말고 달리고, 포털로 바위 벽을 통과하세요.', difficulty: 3, theme: 'cave', bgm: 'twilight', airJumps: 0, dashes: 0 }, data: map10() },
  { id: 'off-rush-hour', settings: { name: '러시 아워', description: '모든 기믹이 총출동하는 화산 코스. 대시 한 번, 타이밍 한 번에 순위가 갈립니다.', difficulty: 5, theme: 'volcano', bgm: 'drive', airJumps: 0, dashes: 1 }, data: map11() },
];
