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
  // 첫 질주 — tutorial-ish, readable, wide gaps never above 4.
  const b = new Builder(176, 24);
  const G = 19;
  b.ground(0, 15, G);
  b.set(3, G - 1, D.START);
  b.ground(18, 31, G);
  b.set(25, G - 1, D.SPIKE_UP);
  b.ground(31, 41, G - 2);
  b.ground(45, 58, G - 2);
  b.row(42, 44, G - 4, D.PLATFORM);
  b.set(47, G - 3, D.CHECKPOINT);
  b.ground(58, 73, G - 4);
  b.set(52, G - 3, D.SPIKE_UP);
  b.set(71, G - 5, D.JUMP_PAD);
  b.ground(78, 94, G - 6);
  b.set(84, G - 7, D.SPIKE_UP);
  b.set(85, G - 7, D.SPIKE_UP);
  b.ground(94, 112, G - 1);
  b.row(98, 105, G - 5, D.PLATFORM);
  b.row(98, 105, G - 2, D.SPIKE_UP);
  b.set(109, G - 2, D.CHECKPOINT);
  b.ground(116, 132, G - 1);
  b.rect(121, G - 3, 123, G - 1, D.BLOCK);
  b.rect(126, G - 5, 128, G - 1, D.BLOCK);
  b.ground(132, 176, G);
  b.set(137, G - 1, D.SPIKE_UP);
  b.set(143, G - 1, D.SPIKE_UP);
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
  b.ground(90, 104, G);
  b.set(92, G - 1, D.JUMP_PAD);
  b.rect(96, G - 6, 104, G, D.GROUND);
  b.ground(104, 120, G - 8);
  b.set(110, G - 9, D.CHECKPOINT);
  b.ground(124, 128, G - 8);
  b.ground(132, 136, G - 6);
  b.ground(140, 144, G - 4);
  b.rect(124, 3, 146, 6, D.GROUND);
  b.row(124, 146, 6, D.SPIKE_DOWN);
  b.ground(144, 190, G - 2);
  b.set(150, G - 3, D.SPIKE_UP);
  b.rect(156, G - 5, 158, G - 2, D.BLOCK);
  b.set(163, G - 3, D.SPIKE_UP);
  b.set(164, G - 3, D.SPIKE_UP);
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
  b.ground(30, 40, G - 4);
  b.mover(42, G - 4, 3, 'x', 6, 3);
  b.ground(54, 70, G - 4);
  b.row(54, 70, 25, D.GROUND);
  b.set(58, G - 5, D.CHECKPOINT);
  b.set(64, G - 5, D.SPIKE_UP);
  b.mover(72, G - 6, 3, 'y', -5, 2);
  b.ground(77, 92, G - 10);
  b.set(84, G - 11, D.SPIKE_UP);
  b.set(85, G - 11, D.SPIKE_UP);
  b.mover(93, G - 10, 2, 'x', 8, 4);
  b.ground(106, 120, G - 8);
  b.set(110, G - 9, D.CHECKPOINT);
  b.ground(124, 128, G - 6);
  b.set(126, G - 7, D.JUMP_PAD);
  b.ground(134, 150, G - 11);
  b.set(143, G - 12, D.SPIKE_UP);
  b.mover(151, G - 11, 3, 'x', 7, 3);
  b.ground(164, 200, G - 4);
  b.set(170, G - 5, D.SPIKE_UP);
  b.rect(175, G - 6, 177, G - 4, D.BLOCK);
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
  b.ground(36, 44, G);
  b.set(41, G - 1, D.JUMP_PAD);
  b.ground(46, 62, G - 8);
  b.set(50, G - 9, D.CHECKPOINT);
  b.set(56, G - 9, D.SPIKE_UP);
  b.ground(62, 80, G - 4);
  b.row(64, 70, G - 7, D.PLATFORM);
  b.row(72, 78, G - 9, D.PLATFORM);
  b.row(64, 80, G - 5, D.SPIKE_UP);
  b.ground(80, 96, G - 11);
  b.set(88, G - 12, D.SPIKE_UP);
  b.ground(96, 110, G);
  b.set(98, G - 1, D.JUMP_PAD);
  b.set(104, G - 1, D.JUMP_PAD);
  b.rect(101, G - 9, 102, G, D.BLOCK);
  b.ground(110, 126, G - 8);
  b.set(114, G - 9, D.CHECKPOINT);
  b.ground(130, 134, G - 9);
  b.ground(138, 142, G - 9);
  b.set(136, G - 2, D.SPIKE_UP);
  b.ground(134, 138, G - 1);
  b.ground(146, 180, G - 6);
  b.set(152, G - 7, D.SPIKE_UP);
  b.set(158, G - 7, D.SPIKE_UP);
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
  b.ground(34, 40, G - 6);
  b.ground(47, 53, G - 3);
  b.set(50, G - 4, D.CHECKPOINT);
  b.ground(60, 66, G - 7);
  b.set(63, G - 8, D.SPIKE_UP);
  b.ground(72, 76, G - 9);
  b.ground(83, 100, G - 5);
  b.set(88, G - 6, D.SPIKE_UP);
  b.set(94, G - 6, D.SPIKE_UP);
  b.ground(106, 112, G - 8);
  b.set(108, G - 9, D.CHECKPOINT);
  b.ground(119, 123, G - 4);
  b.set(121, G - 5, D.JUMP_PAD);
  b.ground(128, 140, G - 11);
  b.ground(146, 150, G - 10);
  b.ground(156, 200, G - 6);
  b.set(162, G - 7, D.SPIKE_UP);
  b.set(168, G - 7, D.SPIKE_UP);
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
  b.set(52, G - 1, D.JUMP_PAD);
  b.rect(55, G - 6, 57, G, D.BLOCK);
  b.ground(60, 80, G - 3);
  b.set(64, G - 4, D.CHECKPOINT);
  b.set(70, G - 4, D.SPIKE_UP);
  b.set(71, G - 4, D.SPIKE_UP);
  b.ground(84, 120, G);
  b.rect(90, G - 2, 92, G, D.BLOCK);
  b.set(96, G - 1, D.SPIKE_UP);
  b.finish(104, G);
  b.decorate([D.DECO_GRASS, D.DECO_FLOWER, D.DECO_BUSH], 3, 4);
  return b.build();
}

export const OFFICIAL_MAPS: OfficialMap[] = [
  { id: 'off-first-dash', settings: { name: '첫 질주', description: '기본 조작을 익히기 좋은 초원 코스. 점프 발판과 체크포인트를 경험해 보세요.', difficulty: 1, theme: 'meadow', bgm: 'breeze', airJumps: 0 }, data: map1() },
  { id: 'off-brawl-8', settings: { name: '8인 난투', description: '짧고 굵은 스프린트. 빠르게 한 판 붙고 싶을 때.', difficulty: 1, theme: 'meadow', bgm: 'rush', airJumps: 0 }, data: map7() },
  { id: 'off-mushroom-cave', settings: { name: '버섯 동굴', description: '낮은 천장과 매달린 가시를 조심하세요. 발판 위로 뛰어오르는 루트가 핵심.', difficulty: 2, theme: 'cave', bgm: 'twilight', airJumps: 0 }, data: map2() },
  { id: 'off-starlight', settings: { name: '별빛 질주', description: '공중 점프가 허용되는 밤하늘 코스. 떠 있는 섬을 건너 결승선까지.', difficulty: 2, theme: 'night', bgm: 'twilight', airJumps: 1 }, data: map6() },
  { id: 'off-lava-steps', settings: { name: '용암 계단', description: '움직이는 발판의 타이밍을 읽어야 하는 화산 코스.', difficulty: 3, theme: 'volcano', bgm: 'drive', airJumps: 0 }, data: map3() },
  { id: 'off-ice-canyon', settings: { name: '얼음 협곡', description: '점프 발판으로 협곡을 오르내리는 수직 코스.', difficulty: 3, theme: 'ice', bgm: 'breeze', airJumps: 0 }, data: map4() },
  { id: 'off-factory-line', settings: { name: '공장 라인', description: '정밀한 점프와 가시 회피. 실수 한 번이 순위를 바꿉니다.', difficulty: 4, theme: 'factory', bgm: 'drive', airJumps: 0 }, data: map5() },
];
