// Official maps shipped with the game (seeded into the DB and available offline).
// Built with a tiny level-building DSL so geometry stays consistent and easy to tweak.
import { T } from './tiles.ts';
import { encodeTiles, registerOfficialMap, type MapData, type MapSettings, type Mover } from './map.ts';

export class Builder {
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
    return registerOfficialMap({ v: 1, w: this.w, h: this.h, tiles: encodeTiles(this.t), movers: this.movers });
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
  const b = new Builder(640, 24);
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
  b.ground(132, 152, G); // flat racing stretch
  b.set(137, G - 1, D.SPIKE_UP);
  b.set(143, G - 1, D.SPIKE_UP);
  // --- second half: hills, a platform over spikes, a pad up to the plateau and back down
  b.ground(156, 170, G - 2);
  b.set(158, G - 3, D.CHECKPOINT);
  b.set(164, G - 3, D.SPIKE_UP);
  b.set(165, G - 3, D.SPIKE_UP);
  b.ground(174, 190, G);
  b.row(178, 184, G - 1, D.SPIKE_UP);
  b.row(178, 184, G - 3, D.PLATFORM);
  b.set(188, G - 1, D.SPIKE_UP);
  b.ground(193, 202, G - 3);
  b.set(200, G - 4, D.JUMP_PAD);
  b.ground(206, 224, G - 9); // high plateau
  b.set(209, G - 10, D.CHECKPOINT);
  b.set(214, G - 10, D.SPIKE_UP);
  b.set(219, G - 10, D.SPIKE_UP);
  b.ground(228, 240, G - 6);
  b.set(234, G - 7, D.SPIKE_UP);
  b.ground(244, 256, G - 3);
  b.set(250, G - 4, D.SPIKE_UP);
  b.ground(260, 276, G);
  b.set(262, G - 1, D.CHECKPOINT);
  b.rect(265, G - 2, 267, G, D.BLOCK);
  b.rect(270, G - 4, 272, G, D.BLOCK);
  b.ground(276, 300, G);
  b.set(284, G - 1, D.SPIKE_UP);
  b.set(292, G - 1, D.SPIKE_UP);
  // --- third part: a staircase climb, a platform bridge, a pad tower and rolling hills
  b.ground(304, 312, G - 2);
  b.ground(315, 322, G - 5);
  b.ground(325, 332, G - 8);
  b.set(327, G - 9, D.CHECKPOINT);
  b.ground(335, 350, G - 11);
  b.set(341, G - 12, D.SPIKE_UP);
  b.set(345, G - 12, D.SPIKE_UP);
  b.ground(354, 360, G - 8);
  b.ground(364, 370, G - 5);
  b.ground(374, 392, G - 2);
  b.set(376, G - 3, D.CHECKPOINT);
  b.set(383, G - 3, D.SPIKE_UP);
  b.set(384, G - 3, D.SPIKE_UP);
  b.ground(392, 420, G); // platform bridge over a spike bed
  b.row(395, 419, G - 1, D.SPIKE_UP);
  b.row(396, 400, G - 4, D.PLATFORM);
  b.row(404, 408, G - 4, D.PLATFORM);
  b.row(412, 416, G - 4, D.PLATFORM);
  b.ground(420, 436, G - 2);
  b.set(422, G - 3, D.CHECKPOINT);
  b.set(429, G - 3, D.SPIKE_UP);
  b.ground(436, 446, G);
  b.set(443, G - 1, D.JUMP_PAD);
  b.ground(449, 462, G - 7);
  b.set(455, G - 8, D.SPIKE_UP);
  b.ground(466, 474, G - 9);
  b.ground(478, 490, G - 6);
  b.set(480, G - 7, D.CHECKPOINT);
  b.set(485, G - 7, D.SPIKE_UP);
  b.ground(494, 510, G - 3);
  b.rect(500, G - 5, 502, G - 3, D.BLOCK);
  b.ground(514, 530, G - 1); // rolling hills
  b.set(521, G - 2, D.SPIKE_UP);
  b.ground(534, 550, G - 3);
  b.set(536, G - 4, D.CHECKPOINT);
  b.set(542, G - 4, D.SPIKE_UP);
  b.ground(554, 570, G - 1);
  b.set(561, G - 2, D.SPIKE_UP);
  b.ground(574, 640, G); // final sprint
  b.set(584, G - 1, D.SPIKE_UP);
  b.set(592, G - 1, D.SPIKE_UP);
  b.set(600, G - 1, D.SPIKE_UP);
  b.finish(612, G);
  b.decorate([D.DECO_GRASS, D.DECO_FLOWER, D.DECO_GRASS, D.DECO_BUSH, D.DECO_ROCK], 3, 11);
  b.set(8, G - 1, D.DECO_SIGN);
  return b.build();
}

function map2(): MapData {
  // 버섯 동굴 — ceilings, low passages, one-way platforms.
  const b = new Builder(620, 26);
  const G = 21;
  b.rect(0, 0, 620, 3, D.GROUND); // ceiling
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
  b.ground(144, 162, G - 2);
  b.set(150, G - 3, D.SPIKE_UP);
  b.rect(156, G - 5, 158, G - 2, D.BLOCK);
  // --- deeper cave: a crawl tunnel, mushroom platforms over spikes, pad climb, hanging spikes
  b.ground(166, 186, G);
  b.rect(170, 3, 182, G - 4, D.GROUND); // low tunnel (4 tiles high)
  b.set(176, G - 1, D.SPIKE_UP);
  b.ground(186, 199, G);
  b.row(188, 199, G - 1, D.SPIKE_UP);
  b.row(188, 192, G - 3, D.PLATFORM);
  b.row(193, 197, G - 6, D.PLATFORM);
  b.ground(199, 214, G - 8);
  b.set(202, G - 9, D.CHECKPOINT);
  b.rect(208, 3, 212, 7, D.GROUND);
  b.row(206, 210, 7, D.SPIKE_DOWN);
  b.ground(214, 232, G - 5);
  b.set(220, G - 6, D.SPIKE_UP);
  b.set(221, G - 6, D.SPIKE_UP);
  b.set(226, G - 6, D.SPIKE_UP);
  b.ground(232, 246, G);
  b.set(234, G - 1, D.JUMP_PAD);
  b.rect(238, G - 6, 246, G, D.GROUND);
  b.ground(246, 262, G - 8);
  b.set(250, G - 9, D.CHECKPOINT);
  b.set(256, G - 9, D.SPIKE_UP);
  b.ground(266, 269, G - 7); // stepping stones under a spiked ceiling
  b.ground(273, 276, G - 5);
  b.ground(280, 284, G - 3);
  b.rect(265, 3, 286, 6, D.GROUND);
  b.row(265, 286, 6, D.SPIKE_DOWN);
  b.ground(284, 330, G - 2);
  b.set(290, G - 3, D.SPIKE_UP);
  b.rect(296, G - 5, 298, G - 2, D.BLOCK);
  // --- the deep warren: crawl tunnels, a mushroom ladder to the roof and back down
  b.set(302, G - 3, D.CHECKPOINT);
  b.rect(306, 3, 326, G - 6, D.GROUND); // low tunnel (4 tiles high)
  b.set(316, G - 3, D.SPIKE_UP);
  b.ground(330, 359, G);
  b.row(332, 359, G - 1, D.SPIKE_UP);
  b.row(332, 336, G - 4, D.PLATFORM); // mushroom ladder
  b.row(339, 343, G - 6, D.PLATFORM);
  b.row(346, 350, G - 8, D.PLATFORM);
  b.row(353, 357, G - 10, D.PLATFORM);
  b.ground(360, 370, G - 12);
  b.set(362, G - 13, D.CHECKPOINT);
  b.set(366, G - 13, D.SPIKE_UP);
  b.ground(374, 378, G - 9);
  b.ground(382, 388, G - 6);
  b.ground(392, 410, G - 3);
  b.set(394, G - 4, D.CHECKPOINT);
  b.rect(398, 3, 404, 8, D.GROUND);
  b.row(398, 404, 8, D.SPIKE_DOWN);
  b.set(406, G - 4, D.SPIKE_UP);
  b.set(407, G - 4, D.SPIKE_UP);
  b.ground(410, 424, G);
  b.set(413, G - 1, D.JUMP_PAD);
  b.rect(417, G - 6, 424, G, D.GROUND);
  b.ground(424, 470, G - 8);
  b.set(428, G - 9, D.CHECKPOINT);
  b.set(434, G - 9, D.SPIKE_UP);
  b.rect(446, 3, 466, G - 12, D.GROUND); // second crawl tunnel
  b.set(456, G - 9, D.SPIKE_UP);
  b.ground(474, 477, G - 6); // stepping stones under a spiked ceiling
  b.ground(481, 484, G - 4);
  b.rect(472, 3, 494, 6, D.GROUND);
  b.row(472, 494, 6, D.SPIKE_DOWN);
  b.ground(488, 520, G - 2);
  b.set(490, G - 3, D.CHECKPOINT);
  b.set(498, G - 3, D.SPIKE_UP);
  b.set(502, G - 3, D.SPIKE_UP);
  b.row(508, 518, G - 3, D.SPIKE_UP);
  b.row(509, 517, G - 5, D.PLATFORM);
  b.ground(520, 540, G);
  b.rect(526, 3, 536, 13, D.GROUND);
  b.set(531, G - 1, D.SPIKE_UP);
  b.set(532, G - 1, D.SPIKE_UP);
  b.ground(544, 620, G - 2); // final run
  b.set(546, G - 3, D.CHECKPOINT);
  b.set(552, G - 3, D.SPIKE_UP);
  b.rect(558, G - 5, 560, G - 2, D.BLOCK);
  b.set(565, G - 3, D.SPIKE_UP);
  b.set(566, G - 3, D.SPIKE_UP);
  b.set(570, G - 3, D.SPIKE_UP);
  b.set(577, G - 3, D.SPIKE_UP);
  b.set(582, G - 3, D.SPIKE_UP);
  b.finish(592, G - 2);
  b.decorate([D.DECO_MUSHROOM, D.DECO_CRYSTAL, D.DECO_ROCK, D.DECO_MUSHROOM], 3, 5);
  return b.build();
}

function map3(): MapData {
  // 용암 계단 — moving platforms over long pits.
  const b = new Builder(370, 26);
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
  b.ground(164, 180, G - 4);
  b.set(170, G - 5, D.SPIKE_UP);
  b.rect(175, G - 6, 177, G - 4, D.BLOCK);
  // --- second crater: ferry, elevator, stepping stones, pad and a last ferry home
  b.mover(182, G - 4, 3, 'x', 8, 3);
  b.ground(196, 212, G - 4);
  b.set(198, G - 5, D.CHECKPOINT);
  b.set(204, G - 5, D.SPIKE_UP);
  b.set(205, G - 5, D.SPIKE_UP);
  b.mover(214, G - 4, 3, 'y', -7, 2); // elevator
  b.ground(219, 234, G - 10);
  b.set(226, G - 11, D.SPIKE_UP);
  b.set(230, G - 11, D.SPIKE_UP);
  b.ground(238, 242, G - 7);
  b.ground(246, 250, G - 4);
  b.mover(252, G - 4, 3, 'x', 7, 4);
  b.ground(265, 282, G - 6);
  b.set(267, G - 7, D.CHECKPOINT);
  b.set(273, G - 7, D.SPIKE_UP);
  b.set(274, G - 7, D.SPIKE_UP);
  b.ground(286, 289, G - 6);
  b.set(287, G - 7, D.JUMP_PAD);
  b.ground(295, 310, G - 11);
  b.set(302, G - 12, D.SPIKE_UP);
  b.mover(311, G - 11, 3, 'x', 7, 3);
  b.ground(324, 370, G - 4); // final run
  b.set(326, G - 5, D.CHECKPOINT);
  b.set(332, G - 5, D.SPIKE_UP);
  b.rect(337, G - 6, 339, G - 4, D.BLOCK);
  b.set(342, G - 5, D.SPIKE_UP);
  b.finish(348, G - 4);
  // lava pits = spikes along the bottom
  for (let x = 0; x < b.w; x++) {
    let open = true;
    for (let y = 0; y < 26; y++) if (b.t[y * b.w + x] === D.GROUND) { open = false; break; }
    if (open) b.set(x, 25, D.SPIKE_UP);
  }
  b.decorate([D.DECO_ROCK, D.DECO_CRYSTAL, D.DECO_GRASS], 4, 3);
  return b.build();
}

function map4(): MapData {
  // 얼음 협곡 — jump pads and vertical play.
  const b = new Builder(615, 30);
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
  b.ground(146, 164, G - 6);
  b.set(152, G - 7, D.SPIKE_UP);
  b.set(158, G - 7, D.SPIKE_UP);
  // --- lower canyon: pad launches, an icy staircase up to the ridge and a double-pad wall
  b.ground(168, 176, G);
  b.set(174, G - 1, D.JUMP_PAD);
  b.ground(180, 196, G - 7);
  b.set(183, G - 8, D.CHECKPOINT);
  b.set(187, G - 8, D.SPIKE_UP);
  b.set(192, G - 8, D.SPIKE_UP);
  b.ground(196, 204, G);
  b.set(201, G - 1, D.JUMP_PAD);
  b.ground(206, 222, G - 8);
  b.set(212, G - 9, D.SPIKE_UP);
  b.set(213, G - 9, D.SPIKE_UP);
  b.ground(226, 232, G - 10);
  b.ground(236, 242, G - 12);
  b.ground(246, 262, G - 12); // ridge
  b.set(248, G - 13, D.CHECKPOINT);
  b.set(254, G - 13, D.SPIKE_UP);
  b.set(255, G - 13, D.SPIKE_UP);
  b.ground(266, 272, G - 8);
  b.ground(276, 282, G - 4);
  b.ground(286, 300, G);
  b.set(288, G - 1, D.JUMP_PAD);
  b.set(294, G - 1, D.JUMP_PAD);
  b.rect(291, G - 9, 292, G, D.BLOCK);
  b.ground(300, 316, G - 8);
  b.set(304, G - 9, D.CHECKPOINT);
  b.set(310, G - 9, D.SPIKE_UP);
  b.ground(320, 338, G - 6);
  b.set(326, G - 7, D.SPIKE_UP);
  b.set(332, G - 7, D.SPIKE_UP);
  // --- glacier: pad launch, a platform ladder to the summit, pillars down and a triple-pad wall
  b.ground(342, 350, G - 2);
  b.ground(350, 362, G);
  b.set(358, G - 1, D.JUMP_PAD);
  b.ground(364, 380, G - 7);
  b.set(366, G - 8, D.CHECKPOINT);
  b.set(372, G - 8, D.SPIKE_UP);
  b.set(373, G - 8, D.SPIKE_UP);
  b.ground(380, 402, G - 4);
  b.row(382, 402, G - 5, D.SPIKE_UP);
  b.row(382, 387, G - 7, D.PLATFORM);
  b.row(390, 395, G - 9, D.PLATFORM);
  b.row(398, 402, G - 11, D.PLATFORM);
  b.ground(405, 420, G - 13); // summit
  b.set(407, G - 14, D.CHECKPOINT);
  b.set(413, G - 14, D.SPIKE_UP);
  b.set(414, G - 14, D.SPIKE_UP);
  b.ground(424, 428, G - 10); // ice pillars down
  b.ground(432, 436, G - 7);
  b.ground(440, 444, G - 4);
  b.ground(448, 470, G);
  b.set(452, G - 1, D.JUMP_PAD);
  b.rect(455, G - 9, 456, G, D.BLOCK);
  b.set(458, G - 1, D.JUMP_PAD);
  b.rect(461, G - 7, 462, G, D.BLOCK);
  b.set(464, G - 1, D.JUMP_PAD);
  b.ground(470, 486, G - 8);
  b.set(472, G - 9, D.CHECKPOINT);
  b.set(478, G - 9, D.SPIKE_UP);
  b.ground(490, 500, G - 10);
  b.ground(504, 520, G - 12); // ridge
  b.set(506, G - 13, D.CHECKPOINT);
  b.set(512, G - 13, D.SPIKE_UP);
  b.set(516, G - 13, D.SPIKE_UP);
  b.ground(524, 530, G - 9);
  b.ground(534, 540, G - 6);
  b.ground(544, 615, G - 4); // final run
  b.set(552, G - 5, D.SPIKE_UP);
  b.set(558, G - 5, D.SPIKE_UP);
  b.set(562, G - 5, D.SPIKE_UP);
  b.set(572, G - 5, D.SPIKE_UP);
  b.finish(582, G - 4);
  b.decorate([D.DECO_CRYSTAL, D.DECO_ROCK, D.DECO_GRASS], 4, 9);
  return b.build();
}

function map5(): MapData {
  // 공장 라인 — precise jumps, spikes, conveyor-like movers.
  const b = new Builder(600, 26);
  const G = 21;
  b.ground(0, 16, G);
  b.set(3, G - 1, D.START);
  b.rect(0, 0, 600, 2, D.BLOCK);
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
  b.ground(165, 182, G - 2);
  b.set(170, G - 3, D.SPIKE_UP);
  b.set(171, G - 3, D.SPIKE_UP);
  b.rect(176, G - 5, 178, G - 2, D.BLOCK);
  // --- second assembly hall: crate steps, a catwalk under the press, lifts and one more ferry
  b.ground(186, 190, G - 4, D.BLOCK);
  b.ground(194, 198, G - 6, D.BLOCK);
  b.ground(202, 206, G - 3, D.BLOCK);
  b.ground(208, 226, G);
  b.row(209, 225, G - 1, D.SPIKE_UP);
  b.row(209, 224, G - 5, D.PLATFORM);
  b.row(214, 220, 8, D.SPIKE_DOWN);
  b.rect(214, 2, 220, 8, D.BLOCK);
  b.ground(226, 236, G - 3);
  b.set(229, G - 4, D.CHECKPOINT);
  b.mover(237, G - 3, 2, 'x', 5, 4);
  b.mover(246, G - 6, 2, 'y', 4, 3);
  b.ground(250, 262, G - 7, D.BLOCK);
  b.set(256, G - 8, D.SPIKE_UP);
  b.ground(266, 270, G - 4, D.BLOCK);
  b.ground(274, 278, G - 2, D.BLOCK);
  b.ground(282, 295, G - 3);
  b.set(284, G - 4, D.CHECKPOINT);
  b.set(289, G - 4, D.SPIKE_UP);
  b.rect(296, 2, 300, G - 10, D.BLOCK);
  b.row(296, 300, G - 10, D.SPIKE_DOWN);
  b.ground(300, 312, G - 5, D.BLOCK);
  b.mover(313, G - 5, 3, 'x', 6, 5);
  b.ground(325, 346, G - 2);
  b.set(330, G - 3, D.SPIKE_UP);
  b.set(331, G - 3, D.SPIKE_UP);
  b.rect(336, G - 5, 338, G - 2, D.BLOCK);
  // --- night shift: ferry, freight lift, a long catwalk under the press, crate steps and a last ferry
  b.mover(348, G - 2, 3, 'x', 6, 3);
  b.ground(360, 372, G - 4, D.BLOCK);
  b.set(362, G - 5, D.CHECKPOINT);
  b.set(368, G - 5, D.SPIKE_UP);
  b.mover(374, G - 4, 3, 'y', -6, 2); // freight lift
  b.ground(379, 392, G - 10, D.BLOCK);
  b.set(381, G - 11, D.CHECKPOINT);
  b.set(386, G - 11, D.SPIKE_UP);
  b.ground(396, 400, G - 7, D.BLOCK);
  b.ground(404, 408, G - 4, D.BLOCK);
  b.ground(412, 430, G);
  b.row(412, 430, G - 1, D.SPIKE_UP);
  b.row(412, 429, G - 4, D.PLATFORM);
  b.rect(418, 2, 424, 9, D.BLOCK);
  b.row(418, 424, 9, D.SPIKE_DOWN);
  b.ground(430, 442, G - 3);
  b.set(432, G - 4, D.CHECKPOINT);
  b.mover(443, G - 3, 3, 'x', 7, 3);
  b.ground(456, 470, G - 5, D.BLOCK);
  b.set(462, G - 6, D.SPIKE_UP);
  b.set(463, G - 6, D.SPIKE_UP);
  b.ground(474, 478, G - 7, D.BLOCK);
  b.ground(482, 486, G - 9, D.BLOCK);
  b.ground(490, 504, G - 6);
  b.set(492, G - 7, D.CHECKPOINT);
  b.set(498, G - 7, D.SPIKE_UP);
  b.rect(505, 2, 509, G - 13, D.BLOCK);
  b.row(505, 509, G - 13, D.SPIKE_DOWN);
  b.ground(509, 522, G - 6, D.BLOCK);
  b.mover(523, G - 6, 3, 'x', 6, 4);
  b.ground(535, 600, G - 2); // final run
  b.set(537, G - 3, D.CHECKPOINT);
  b.set(542, G - 3, D.SPIKE_UP);
  b.set(543, G - 3, D.SPIKE_UP);
  b.rect(548, G - 5, 550, G - 2, D.BLOCK);
  b.set(556, G - 3, D.SPIKE_UP);
  b.set(562, G - 3, D.SPIKE_UP);
  b.finish(572, G - 2);
  for (let x = 0; x < b.w; x++) {
    let open = true;
    for (let y = 2; y < 26; y++) if (b.t[y * b.w + x] !== D.EMPTY) { open = false; break; }
    if (open) b.set(x, 25, D.SPIKE_UP);
  }
  b.decorate([D.DECO_LAMP, D.DECO_ROCK, D.DECO_SIGN], 5, 13);
  return b.build();
}

function map6(): MapData {
  // 별빛 질주 — double jump enabled, floaty islands.
  const b = new Builder(610, 26);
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
  b.ground(156, 172, G - 6);
  b.set(162, G - 7, D.SPIKE_UP);
  b.set(168, G - 7, D.SPIKE_UP);
  // --- second constellation: more islands (same gap sizes), a pad launch and a last hop chain
  b.ground(178, 184, G - 9);
  b.set(183, G - 10, D.SPIKE_UP);
  b.ground(190, 196, G - 5);
  b.set(192, G - 6, D.CHECKPOINT);
  b.ground(203, 207, G - 9);
  b.ground(213, 225, G - 7);
  b.set(217, G - 8, D.SPIKE_UP);
  b.set(221, G - 8, D.SPIKE_UP);
  b.ground(231, 235, G - 4);
  b.set(233, G - 5, D.JUMP_PAD);
  b.ground(240, 252, G - 11);
  b.set(242, G - 12, D.CHECKPOINT);
  b.set(247, G - 12, D.SPIKE_UP);
  b.ground(258, 262, G - 12);
  b.ground(268, 274, G - 8);
  b.ground(280, 286, G - 5);
  b.set(285, G - 6, D.SPIKE_UP);
  b.ground(292, 298, G - 8);
  b.ground(304, 322, G - 6);
  b.set(306, G - 7, D.CHECKPOINT);
  b.set(314, G - 7, D.SPIKE_UP);
  // --- milky way: a long island chain (same 5-7 tile gaps), a pad launch and a dip back down
  b.ground(328, 334, G - 9);
  b.ground(340, 346, G - 12);
  b.set(345, G - 13, D.SPIKE_UP);
  b.ground(352, 358, G - 8);
  b.set(354, G - 9, D.CHECKPOINT);
  b.ground(364, 368, G - 11);
  b.ground(374, 388, G - 7);
  b.set(379, G - 8, D.SPIKE_UP);
  b.set(384, G - 8, D.SPIKE_UP);
  b.ground(394, 398, G - 4);
  b.set(396, G - 5, D.JUMP_PAD);
  b.ground(403, 415, G - 11);
  b.set(405, G - 12, D.CHECKPOINT);
  b.set(410, G - 12, D.SPIKE_UP);
  b.ground(421, 425, G - 13);
  b.ground(431, 437, G - 9);
  b.ground(443, 449, G - 6);
  b.set(448, G - 7, D.SPIKE_UP);
  b.ground(455, 459, G - 10);
  b.ground(465, 481, G - 7);
  b.set(467, G - 8, D.CHECKPOINT);
  b.set(472, G - 8, D.SPIKE_UP);
  b.set(477, G - 8, D.SPIKE_UP);
  b.ground(487, 491, G - 10);
  b.ground(497, 503, G - 6);
  b.ground(509, 513, G - 9);
  b.ground(519, 525, G - 5);
  b.set(524, G - 6, D.SPIKE_UP);
  b.ground(531, 537, G - 8);
  b.ground(543, 610, G - 6); // final run
  b.set(545, G - 7, D.CHECKPOINT);
  b.set(553, G - 7, D.SPIKE_UP);
  b.set(559, G - 7, D.SPIKE_UP);
  b.set(564, G - 7, D.SPIKE_UP);
  b.set(572, G - 7, D.SPIKE_UP);
  b.finish(582, G - 6);
  b.decorate([D.DECO_GRASS, D.DECO_FLOWER, D.DECO_LAMP, D.DECO_BUSH], 3, 21);
  return b.build();
}

function map7(): MapData {
  // 8인 난투 — wide, simple lanes for big pack races.
  const b = new Builder(600, 22);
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
  b.ground(85, 110, G); // gap widened 4 -> 5
  b.rect(90, G - 2, 92, G, D.BLOCK);
  b.set(96, G - 1, D.SPIKE_UP);
  b.set(97, G - 1, D.SPIKE_UP);
  b.set(104, G - 1, D.SPIKE_UP);
  // --- second lap: the same ingredients remixed, with wide lanes for pack racing
  b.ground(114, 130, G - 2);
  b.row(119, 124, G - 3, D.SPIKE_UP);
  b.row(118, 125, G - 5, D.PLATFORM);
  b.ground(134, 154, G);
  b.set(136, G - 1, D.CHECKPOINT);
  b.set(141, G - 1, D.JUMP_PAD);
  b.rect(144, G - 6, 146, G, D.BLOCK);
  b.ground(154, 172, G - 3);
  b.set(162, G - 4, D.SPIKE_UP);
  b.set(163, G - 4, D.SPIKE_UP);
  b.ground(176, 206, G);
  b.rect(181, G - 2, 183, G, D.BLOCK);
  b.set(188, G - 1, D.SPIKE_UP);
  b.set(189, G - 1, D.SPIKE_UP);
  b.set(195, G - 1, D.SPIKE_UP);
  // --- third lap: hills, a platform hop, a pad wall, islands and wide lanes for the pack
  b.ground(210, 224, G - 2);
  b.set(212, G - 3, D.CHECKPOINT);
  b.set(218, G - 3, D.SPIKE_UP);
  b.set(219, G - 3, D.SPIKE_UP);
  b.ground(228, 240, G - 4);
  b.ground(244, 296, G - 1);
  b.set(248, G - 2, D.SPIKE_UP);
  b.row(256, 272, G - 2, D.SPIKE_UP);
  b.row(255, 263, G - 3, D.PLATFORM);
  b.row(266, 273, G - 3, D.PLATFORM);
  b.set(282, G - 2, D.CHECKPOINT);
  b.set(290, G - 2, D.JUMP_PAD);
  b.rect(293, G - 7, 295, G - 1, D.BLOCK);
  b.ground(295, 312, G - 4);
  b.set(302, G - 5, D.SPIKE_UP);
  b.set(303, G - 5, D.SPIKE_UP);
  b.set(308, G - 5, D.SPIKE_UP);
  b.ground(316, 330, G - 2);
  b.ground(334, 350, G);
  b.set(336, G - 1, D.CHECKPOINT);
  b.rect(342, G - 3, 344, G, D.BLOCK);
  b.set(347, G - 1, D.SPIKE_UP);
  b.ground(354, 360, G - 2); // islands
  b.ground(364, 370, G - 3);
  b.ground(374, 380, G - 1);
  b.ground(384, 420, G); // wide lane
  b.set(386, G - 1, D.CHECKPOINT);
  b.rect(392, G - 2, 394, G, D.BLOCK);
  b.set(400, G - 1, D.SPIKE_UP);
  b.set(401, G - 1, D.SPIKE_UP);
  b.rect(408, G - 3, 410, G, D.BLOCK);
  b.set(415, G - 1, D.SPIKE_UP);
  b.ground(423, 440, G - 3);
  b.set(425, G - 4, D.CHECKPOINT);
  b.set(432, G - 4, D.SPIKE_UP);
  b.ground(444, 452, G);
  b.set(449, G - 1, D.JUMP_PAD);
  b.ground(455, 470, G - 7);
  b.set(461, G - 8, D.SPIKE_UP);
  b.ground(474, 488, G - 4);
  b.set(480, G - 5, D.SPIKE_UP);
  b.set(481, G - 5, D.SPIKE_UP);
  b.ground(492, 504, G - 1);
  b.set(494, G - 2, D.CHECKPOINT);
  b.ground(508, 600, G); // final sprint
  b.rect(513, G - 2, 515, G, D.BLOCK);
  b.set(520, G - 1, D.SPIKE_UP);
  b.set(521, G - 1, D.SPIKE_UP);
  b.set(527, G - 1, D.SPIKE_UP);
  b.set(534, G - 1, D.SPIKE_UP);
  b.set(544, G - 1, D.SPIKE_UP);
  b.set(556, G - 1, D.SPIKE_UP);
  b.finish(586, G);
  b.decorate([D.DECO_GRASS, D.DECO_FLOWER, D.DECO_BUSH], 3, 4);
  return b.build();
}


/**
 * Climbing tower: a steep stack of one-way platforms (each 3 rows above and 2 tiles right of
 * the previous one) in front of a tall wall that can only be passed over the top.
 * Lays its own floor from x-2; returns the x just after the wall.
 */
function tower(b: Builder, x: number, base: number, n: number, plat: number = D.PLATFORM): number {
  b.ground(x - 2, x + 2 * n + 2, base);
  for (let i = 1; i <= n; i++) b.row(x + 2 * (i - 1), x + 2 * (i - 1) + 4, base - 3 * i, plat);
  const wx = x + 2 * n + 2;
  b.rect(wx, base - 3 * n, wx + 2, base, D.BLOCK);
  b.ground(wx, wx + 2, base, D.BLOCK);
  return wx + 2;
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
  const b = new Builder(940, 24);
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
  b.ground(146, 184, G);
  b.row(150, 156, G, D.CONVEYOR_L);
  b.set(160, G - 1, D.SPIKE_UP);
  b.set(166, G - 1, D.SPIKE_UP);
  // --- practice lap 2: the same lessons back to back, a little faster
  b.rect(172, G - 7, 174, G, D.CRACKED);
  b.set(177, G - 1, D.CHECKPOINT);
  b.ground(195, 210, G); // dash gap
  b.set(197, G - 1, D.CHECKPOINT);
  b.set(202, G - 1, D.BOOST_R);
  b.ground(222, 240, G - 1); // boost long jump
  b.set(226, G - 2, D.CHECKPOINT);
  b.set(234, G - 2, D.SPIKE_UP);
  b.set(235, G - 2, D.SPIKE_UP);
  b.set(249, G - 4, D.DASH_ORB); // orb chain
  b.set(258, G - 4, D.DASH_ORB);
  b.ground(266, 296, G);
  b.set(268, G - 1, D.CHECKPOINT);
  b.row(272, 284, G, D.CONVEYOR_R);
  b.set(278, G - 1, D.SPIKE_UP);
  b.set(282, G - 1, D.SPIKE_UP);
  b.rect(290, 0, 292, G - 2, D.BLOCK); // low door
  b.rect(290, G - 2, 292, G, D.CRACKED);
  b.ground(296, 336, G); // open sprint
  b.row(300, 306, G, D.CONVEYOR_L);
  b.set(310, G - 1, D.SPIKE_UP);
  b.set(316, G - 1, D.SPIKE_UP);
  b.set(324, G - 1, D.SPIKE_UP);
  b.set(330, G - 1, D.BOOST_R);
  b.ground(348, 380, G);
  b.set(350, G - 1, D.CHECKPOINT);
  b.rect(360, G - 7, 362, G, D.CRACKED);
  b.set(370, G - 1, D.SPIKE_UP);
  // --- graduation course: hill climb, a dash off the summit, a 3-orb chain, doors and walls
  b.ground(384, 394, G - 2);
  b.ground(397, 404, G - 4);
  b.ground(407, 414, G - 6);
  b.ground(417, 430, G - 8); // summit
  b.set(419, G - 9, D.CHECKPOINT);
  b.rect(424, G - 15, 426, G - 8, D.CRACKED);
  b.ground(441, 480, G - 5); // dash gap down
  b.set(446, G - 6, D.SPIKE_UP);
  b.set(449, G - 6, D.CHECKPOINT);
  b.row(452, 470, G - 5, D.CONVEYOR_L);
  b.set(458, G - 6, D.SPIKE_UP);
  b.set(465, G - 6, D.SPIKE_UP);
  b.set(489, G - 8, D.DASH_ORB); // 3-orb chain
  b.set(498, G - 8, D.DASH_ORB);
  b.set(507, G - 8, D.DASH_ORB);
  b.ground(515, 560, G - 5);
  b.set(517, G - 6, D.CHECKPOINT);
  b.rect(526, 0, 528, G - 7, D.BLOCK); // low door
  b.rect(526, G - 7, 528, G - 5, D.CRACKED);
  b.row(532, 542, G - 5, D.CONVEYOR_R);
  b.set(537, G - 6, D.SPIKE_UP);
  b.rect(550, G - 12, 552, G - 5, D.CRACKED);
  b.set(556, G - 6, D.BOOST_R);
  b.ground(572, 590, G - 3); // boost long jump down
  b.set(574, G - 4, D.CHECKPOINT);
  b.set(582, G - 4, D.SPIKE_UP);
  b.set(583, G - 4, D.SPIKE_UP);
  b.ground(594, 630, G);
  b.set(596, G - 1, D.CHECKPOINT);
  b.rect(605, G - 2, 607, G, D.BLOCK);
  b.rect(611, G - 4, 613, G, D.BLOCK);
  b.set(620, G - 1, D.SPIKE_UP);
  b.ground(641, 660, G); // dash gap
  b.set(643, G - 1, D.CHECKPOINT);
  b.rect(650, G - 7, 652, G, D.CRACKED);
  b.ground(664, 670, G - 2); // islands
  b.ground(674, 680, G - 4);
  b.ground(684, 690, G - 2);
  b.ground(694, 716, G);
  b.set(696, G - 1, D.CHECKPOINT);
  // lift walls: too tall to jump or dash past, ride the lift to the top
  b.mover(713, G - 1, 3, 'y', -11, 2);
  b.ground(716, 730, G - 12, D.BLOCK);
  b.set(718, G - 13, D.CHECKPOINT);
  b.rect(724, G - 18, 726, G - 12, D.CRACKED);
  b.ground(734, 776, G);
  b.set(736, G - 1, D.CHECKPOINT);
  b.row(740, 750, G, D.CONVEYOR_L);
  b.set(745, G - 1, D.SPIKE_UP);
  b.set(756, G - 1, D.SPIKE_UP);
  b.rect(764, G - 7, 766, G, D.CRACKED);
  b.mover(773, G - 1, 3, 'y', -11, 2);
  b.ground(776, 792, G - 12, D.BLOCK);
  b.set(778, G - 13, D.CHECKPOINT);
  b.set(785, G - 13, D.SPIKE_UP);
  b.ground(796, 812, G);
  b.set(798, G - 1, D.SPIKE_UP);
  b.ground(823, 840, G); // dash gap
  b.set(825, G - 1, D.CHECKPOINT);
  b.mover(837, G - 1, 3, 'y', -11, 2);
  b.ground(840, 852, G - 12, D.BLOCK);
  b.rect(846, G - 18, 848, G - 12, D.CRACKED);
  b.ground(856, 940, G); // final run
  b.set(858, G - 1, D.CHECKPOINT);
  b.row(864, 872, G, D.CONVEYOR_L);
  b.set(868, G - 1, D.SPIKE_UP);
  b.set(880, G - 1, D.SPIKE_UP);
  b.set(888, G - 1, D.SPIKE_UP);
  b.finish(904, G);
  pitSpikes(b);
  b.decorate([D.DECO_GRASS, D.DECO_FLOWER, D.DECO_GRASS, D.DECO_BUSH], 3, 31);
  return b.build();
}

function map9(): MapData {
  // 스위치 공장 — ON/OFF switches, colour blocks, beat blocks and conveyors.
  const b = new Builder(600, 26);
  const G = 21;
  b.rect(0, 0, 600, 2, D.BLOCK); // ceiling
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
  b.ground(152, 190, G - 5);
  b.row(158, 164, G - 6, D.SPIKE_UP);
  b.row(157, 165, G - 8, D.SW_BLUE);
  b.row(172, 182, G - 5, D.CONVEYOR_R);
  b.set(178, G - 6, D.SPIKE_UP);
  // --- upper floor: another beat gate, then the switch puzzle in reverse
  b.rect(190, 2, 191, G - 5, D.BEAT_A);
  b.row(191, 202, G - 5, D.BEAT_B);
  b.ground(202, 204, G - 5);
  b.rect(203, 2, 204, G - 5, D.BEAT_B);
  b.row(204, 214, G - 5, D.BEAT_A);
  b.ground(214, 232, G - 5);
  b.set(216, G - 6, D.CHECKPOINT);
  b.set(224, G - 6, D.SWITCH); // land on it: blue -> red
  b.row(232, 244, G - 5, D.SW_RED); // red bridge
  b.row(232, 244, G - 9, D.SW_BLUE);
  b.ground(244, 260, G - 5);
  b.set(246, G - 6, D.CHECKPOINT);
  b.set(252, G - 9, D.SWITCH); // bonk it: red -> blue
  b.rect(258, 2, 260, G - 5, D.SW_RED);
  b.row(260, 272, G - 5, D.SW_BLUE); // blue bridge
  b.ground(272, 363, G - 5);
  b.set(274, G - 6, D.CHECKPOINT);
  b.row(278, 288, G - 5, D.CONVEYOR_L);
  b.set(283, G - 6, D.SPIKE_UP);
  b.row(290, 298, G - 5, D.CONVEYOR_R);
  b.set(294, G - 6, D.SPIKE_UP);
  b.row(306, 312, G - 6, D.SPIKE_UP);
  b.row(305, 313, G - 8, D.SW_BLUE);
  // --- top floor: beat doors, a red staircase to the gantry, the switch again and the long way down
  b.set(316, G - 6, D.CHECKPOINT);
  b.rect(320, 2, 321, G - 5, D.BEAT_A); // beat door
  b.rect(334, 2, 335, G - 5, D.BEAT_B);
  b.row(340, 350, G - 5, D.CONVEYOR_L);
  b.set(345, G - 6, D.SPIKE_UP);
  b.set(354, G - 6, D.CHECKPOINT);
  b.set(360, G - 6, D.SWITCH); // land on it: blue -> red
  b.row(365, 369, G - 7, D.SW_RED); // red staircase
  b.row(372, 376, G - 9, D.SW_RED);
  b.ground(379, 394, G - 11); // gantry
  b.set(381, G - 12, D.CHECKPOINT);
  b.set(386, G - 15, D.SWITCH); // bonk it: red -> blue
  b.rect(392, 2, 394, G - 11, D.SW_RED);
  b.row(394, 406, G - 11, D.SW_BLUE);
  b.ground(406, 414, G - 11);
  b.ground(418, 424, G - 8);
  b.ground(428, 476, G - 5);
  b.set(430, G - 6, D.CHECKPOINT);
  b.row(436, 446, G - 5, D.CONVEYOR_R);
  b.set(441, G - 6, D.SPIKE_UP);
  b.row(452, 462, G - 5, D.CONVEYOR_L);
  b.set(457, G - 6, D.SPIKE_UP);
  b.rect(470, 2, 471, G - 5, D.BEAT_A);
  b.ground(480, 486, G - 3, D.BLOCK);
  b.ground(490, 496, G - 1, D.BLOCK);
  b.ground(500, 600, G); // ground floor, final run
  b.set(502, G - 1, D.CHECKPOINT);
  b.row(508, 514, G - 1, D.SPIKE_UP);
  b.row(507, 515, G - 3, D.SW_BLUE);
  b.row(520, 528, G, D.CONVEYOR_L);
  b.set(524, G - 1, D.SPIKE_UP);
  b.rect(536, 2, 537, G, D.BEAT_B);
  b.set(548, G - 1, D.SPIKE_UP);
  b.set(556, G - 1, D.SPIKE_UP);
  b.set(566, G - 1, D.SPIKE_UP);
  b.finish(582, G);
  pitSpikes(b, 2);
  b.decorate([D.DECO_LAMP, D.DECO_ROCK, D.DECO_SIGN], 5, 17);
  return b.build();
}

function map10(): MapData {
  // 포털 동굴 — crumbling bridges and portal shortcuts through solid rock.
  const b = new Builder(700, 26);
  const G = 21;
  b.rect(0, 0, 700, 3, D.GROUND); // ceiling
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
  b.ground(164, 206, G);
  b.set(166, G - 1, D.CHECKPOINT);
  b.set(170, G - 1, D.SPIKE_UP);
  b.set(175, G - 1, D.SPIKE_UP);
  b.set(176, G - 1, D.SPIKE_UP);
  // --- deeper tunnels. New portal pairs sit on the same row to the right of the old ones,
  // so the row-major pairing (1st<->2nd, 3rd<->4th per colour) stays intact.
  b.set(182, G - 1, D.PORTAL_A);
  b.rect(184, 3, 190, G, D.GROUND);
  b.set(192, G - 1, D.PORTAL_A);
  b.set(200, G - 1, D.SPIKE_UP);
  // crumbling stairs up to a ledge
  b.row(210, 214, G - 2, D.CRUMBLE);
  b.row(217, 221, G - 4, D.CRUMBLE);
  b.row(224, 228, G - 6, D.CRUMBLE);
  b.ground(231, 246, G - 8);
  b.set(234, G - 9, D.CHECKPOINT);
  b.rect(238, 3, 244, 7, D.GROUND);
  b.row(238, 244, 7, D.SPIKE_DOWN);
  b.row(246, 262, G - 8, D.CRUMBLE); // keep running!
  b.ground(262, 278, G - 8);
  b.set(270, G - 9, D.SPIKE_UP);
  // crumbling stairs down
  b.row(280, 283, G - 6, D.CRUMBLE);
  b.row(286, 289, G - 4, D.CRUMBLE);
  b.row(292, 295, G - 2, D.CRUMBLE);
  b.ground(298, 336, G);
  b.set(300, G - 1, D.CHECKPOINT);
  b.set(306, G - 1, D.SPIKE_UP);
  b.set(309, G - 1, D.SPIKE_UP);
  b.set(314, G - 1, D.PORTAL_B);
  b.rect(316, 3, 320, G, D.GROUND);
  b.set(322, G - 1, D.PORTAL_B);
  b.row(336, 350, G, D.CRUMBLE);
  b.row(340, 346, 3, D.SPIKE_DOWN);
  b.ground(350, 372, G);
  b.set(356, G - 1, D.SPIKE_UP);
  b.set(362, G - 1, D.SPIKE_UP);
  // --- the lower galleries: a crumbling climb, a ledge run, two more portal tunnels
  b.row(376, 380, G - 2, D.CRUMBLE);
  b.row(383, 387, G - 4, D.CRUMBLE);
  b.row(390, 394, G - 6, D.CRUMBLE);
  b.row(397, 401, G - 8, D.CRUMBLE);
  b.ground(404, 428, G - 10);
  b.set(406, G - 11, D.CHECKPOINT);
  b.set(416, G - 11, D.SPIKE_UP);
  b.row(428, 444, G - 10, D.CRUMBLE); // keep running!
  b.ground(444, 452, G - 10);
  b.row(455, 458, G - 7, D.CRUMBLE);
  b.row(461, 464, G - 4, D.CRUMBLE);
  b.row(467, 470, G - 1, D.CRUMBLE);
  b.ground(473, 516, G);
  b.set(475, G - 1, D.CHECKPOINT);
  b.set(481, G - 1, D.SPIKE_UP);
  b.set(486, G - 1, D.PORTAL_B);
  b.rect(488, 3, 494, G, D.GROUND);
  b.set(496, G - 1, D.PORTAL_B);
  b.set(504, G - 1, D.SPIKE_UP);
  b.set(505, G - 1, D.SPIKE_UP);
  b.row(516, 532, G, D.CRUMBLE);
  b.row(520, 528, 3, D.SPIKE_DOWN);
  b.ground(532, 580, G);
  b.set(534, G - 1, D.CHECKPOINT);
  b.set(546, G - 1, D.PORTAL_A);
  b.rect(548, 3, 556, G, D.GROUND);
  b.set(558, G - 1, D.PORTAL_A);
  b.set(568, G - 1, D.SPIKE_UP);
  b.row(584, 588, G - 2, D.CRUMBLE);
  b.row(591, 595, G - 4, D.CRUMBLE);
  b.ground(598, 610, G - 6);
  b.set(600, G - 7, D.CHECKPOINT);
  b.set(605, G - 7, D.SPIKE_UP);
  b.row(613, 617, G - 4, D.CRUMBLE);
  b.row(620, 624, G - 2, D.CRUMBLE);
  b.ground(627, 700, G); // final run
  b.set(633, G - 1, D.SPIKE_UP);
  b.set(638, G - 1, D.SPIKE_UP);
  b.set(639, G - 1, D.SPIKE_UP);
  b.set(648, G - 1, D.SPIKE_UP);
  b.set(658, G - 1, D.SPIKE_UP);
  b.finish(676, G);
  pitSpikes(b, 3);
  b.decorate([D.DECO_MUSHROOM, D.DECO_CRYSTAL, D.DECO_ROCK], 3, 29);
  return b.build();
}

function map11(): MapData {
  // 러시 아워 — hard mixed course: every gimmick, one dash charge, no mercy.
  const b = new Builder(960, 26);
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
  b.ground(189, 214, G - 3);
  b.rect(200, G - 9, 202, G - 3, D.CRACKED);
  b.set(193, G - 4, D.CHECKPOINT);
  b.set(208, G - 4, D.SPIKE_UP);
  b.set(209, G - 4, D.SPIKE_UP);
  // --- second loop: everything again, one floor higher and with the switch reversed
  b.set(220, G - 6, D.DASH_ORB); // orb + dash under a spike ceiling
  b.row(216, 228, G - 10, D.SPIKE_DOWN);
  b.rect(216, 0, 228, G - 10, D.GROUND);
  b.ground(232, 248, G - 3);
  b.set(234, G - 4, D.CHECKPOINT);
  b.set(240, G - 7, D.SWITCH); // bonk it: blue -> red
  b.rect(246, 0, 248, G - 3, D.SW_BLUE);
  b.row(248, 260, G - 3, D.SW_RED);
  b.ground(260, 268, G - 3);
  b.set(262, G - 4, D.CHECKPOINT);
  b.set(266, G - 4, D.SPIKE_UP);
  b.row(270, 274, G - 4, D.BEAT_B); // beat blocks + crumble
  b.row(276, 280, G - 6, D.BEAT_A);
  b.row(282, 288, G - 5, D.CRUMBLE);
  b.ground(290, 308, G - 5);
  b.set(292, G - 6, D.CHECKPOINT);
  b.set(296, G - 6, D.SPIKE_UP);
  b.set(300, G - 6, D.PORTAL_A); // orange pair: the only orange portals on this map
  b.rect(306, 0, 308, G - 5, D.GROUND);
  b.ground(318, 352, G - 2);
  b.set(320, G - 3, D.PORTAL_A);
  b.set(324, G - 3, D.CHECKPOINT);
  b.row(328, 338, G - 2, D.CONVEYOR_L);
  b.set(333, G - 3, D.SPIKE_UP);
  b.set(344, G - 3, D.SPIKE_UP);
  b.set(348, G - 3, D.BOOST_R);
  b.ground(365, 392, G - 4);
  b.set(369, G - 5, D.CHECKPOINT);
  b.rect(378, G - 10, 380, G - 4, D.CRACKED);
  b.set(386, G - 5, D.SPIKE_UP);
  b.ground(403, 420, G - 4); // dash-jump gap
  b.set(405, G - 5, D.CHECKPOINT);
  b.set(412, G - 5, D.SPIKE_UP);
  b.row(420, 432, G - 4, D.CRUMBLE); // keep running!
  b.ground(432, 450, G - 4);
  b.set(440, G - 5, D.SPIKE_UP);
  b.set(441, G - 5, D.SPIKE_UP);
  // --- third loop: beat stairs to the roof, lifts up the furnace walls, and the long way home
  b.row(453, 457, G - 6, D.BEAT_A); // beat stairs
  b.row(460, 464, G - 8, D.BEAT_B);
  b.ground(467, 490, G - 10);
  b.set(469, G - 11, D.CHECKPOINT);
  b.set(482, G - 14, D.SWITCH); // bonk it: red -> blue
  b.rect(488, 0, 490, G - 10, D.SW_RED);
  b.row(490, 504, G - 10, D.SW_BLUE);
  b.ground(504, 512, G - 10);
  b.row(515, 519, G - 7, D.CRUMBLE); // crumbling stairs down
  b.row(522, 526, G - 4, D.CRUMBLE);
  b.row(529, 533, G - 2, D.CRUMBLE);
  b.ground(536, 570, G - 1);
  b.set(538, G - 2, D.CHECKPOINT);
  b.row(544, 554, G - 1, D.CONVEYOR_L);
  b.set(549, G - 2, D.SPIKE_UP);
  b.rect(558, G - 8, 560, G - 1, D.CRACKED);
  b.set(576, G - 4, D.DASH_ORB); // orb + dash under a spike ceiling
  b.row(572, 584, G - 8, D.SPIKE_DOWN);
  b.rect(572, 0, 584, G - 8, D.GROUND);
  b.ground(588, 608, G - 1);
  b.set(590, G - 2, D.CHECKPOINT);
  b.set(600, G - 2, D.PORTAL_B); // purple pair #2 (same row, right of pair #1's exit)
  b.rect(606, 0, 608, G - 1, D.GROUND);
  b.ground(618, 646, G - 1);
  b.set(620, G - 2, D.PORTAL_B);
  b.set(630, G - 2, D.SPIKE_UP);
  b.mover(643, G - 2, 3, 'y', -10, 2); // furnace lift: ride it up the wall
  b.ground(646, 662, G - 12, D.BLOCK);
  b.set(648, G - 13, D.CHECKPOINT);
  b.set(654, G - 13, D.SPIKE_UP);
  b.ground(666, 676, G - 1);
  b.set(672, G - 2, D.SWITCH); // land on it: blue -> red
  b.row(676, 688, G - 1, D.SW_RED);
  b.row(676, 688, G - 5, D.SW_BLUE);
  b.ground(688, 712, G - 1);
  b.set(690, G - 2, D.CHECKPOINT);
  b.rect(696, 0, 697, G - 1, D.BEAT_B); // beat doors
  b.rect(704, 0, 705, G - 1, D.BEAT_A);
  b.set(708, G - 2, D.BOOST_R);
  b.ground(725, 760, G - 3); // boost long jump
  b.set(727, G - 4, D.CHECKPOINT);
  b.rect(736, G - 9, 738, G - 3, D.CRACKED);
  b.set(744, G - 4, D.SPIKE_UP);
  b.set(745, G - 4, D.SPIKE_UP);
  b.mover(757, G - 4, 3, 'y', -10, 2); // second furnace lift
  b.ground(760, 774, G - 14, D.BLOCK);
  b.set(762, G - 15, D.CHECKPOINT);
  b.set(768, G - 15, D.SPIKE_UP);
  b.ground(778, 792, G - 4);
  b.set(780, G - 5, D.CHECKPOINT);
  b.ground(803, 830, G - 4); // dash-jump gap
  b.set(805, G - 5, D.CHECKPOINT);
  b.row(830, 842, G - 4, D.CRUMBLE); // keep running!
  b.ground(842, 862, G - 4);
  b.set(844, G - 5, D.CHECKPOINT);
  b.rect(850, 0, 851, G - 4, D.BEAT_B); // beat door
  b.mover(859, G - 5, 3, 'y', -10, 2); // last furnace lift
  b.ground(862, 876, G - 15, D.BLOCK);
  b.set(864, G - 16, D.CHECKPOINT);
  b.rect(870, 0, 872, G - 15, D.CRACKED);
  b.ground(880, 960, G - 4); // final run
  b.set(888, G - 5, D.SPIKE_UP);
  b.set(889, G - 5, D.SPIKE_UP);
  b.set(896, G - 5, D.SPIKE_UP);
  b.rect(904, 0, 905, G - 4, D.BEAT_A); // last beat door
  b.set(915, G - 5, D.SPIKE_UP);
  b.finish(930, G - 4);
  pitSpikes(b);
  b.decorate([D.DECO_ROCK, D.DECO_CRYSTAL], 4, 41);
  return b.build();
}

// ---- short sprints: about 30 seconds each, easy to medium

function map12(): MapData {
  // 벚꽃 하늘정원 — floating gardens with an air jump, gentle gaps.
  const b = new Builder(340, 24);
  const G = 19;
  b.ground(0, 18, G);
  b.set(3, G - 1, D.START);
  b.ground(22, 34, G - 1);
  b.set(28, G - 2, D.SPIKE_UP);
  b.rect(39, G - 3, 48, G - 1, D.GROUND); // floating gardens
  b.set(41, G - 4, D.CHECKPOINT);
  b.rect(53, G - 5, 62, G - 3, D.GROUND);
  b.rect(67, G - 7, 78, G - 5, D.GROUND);
  b.set(69, G - 8, D.CHECKPOINT);
  b.row(82, 87, G - 5, D.PLATFORM);
  b.row(91, 96, G - 3, D.PLATFORM);
  b.ground(100, 122, G - 1);
  b.set(102, G - 2, D.CHECKPOINT);
  b.set(109, G - 2, D.SPIKE_UP);
  b.set(119, G - 2, D.JUMP_PAD);
  b.rect(124, G - 8, 138, G - 6, D.GROUND);
  b.set(128, G - 9, D.CHECKPOINT);
  b.row(130, 136, G - 12, D.PLATFORM); // optional petal road: pad + air jump, then a dash panel
  b.set(131, G - 13, D.CHECKPOINT);
  b.row(141, 147, G - 12, D.PLATFORM);
  b.row(152, 158, G - 11, D.PLATFORM);
  b.set(155, G - 12, D.BOOST_R);
  b.rect(144, G - 6, 152, G - 4, D.GROUND);
  b.rect(156, G - 4, 163, G - 2, D.GROUND);
  b.ground(167, 194, G); // wide meadow: the petal road lands here at speed
  b.set(173, G - 1, D.CHECKPOINT);
  b.set(188, G - 1, D.SPIKE_UP);
  b.rect(199, G - 3, 206, G - 1, D.GROUND); // blossom stairs
  b.rect(211, G - 6, 218, G - 4, D.GROUND);
  b.rect(223, G - 9, 238, G - 7, D.GROUND);
  b.set(225, G - 10, D.CHECKPOINT);
  b.set(232, G - 10, D.SPIKE_UP);
  b.row(243, 248, G - 7, D.PLATFORM);
  b.row(253, 258, G - 4, D.PLATFORM);
  b.ground(263, 280, G - 1);
  b.set(265, G - 2, D.CHECKPOINT);
  b.set(273, G - 2, D.SPIKE_UP);
  b.set(274, G - 2, D.SPIKE_UP);
  b.rect(285, G - 3, 292, G - 1, D.GROUND); // last two blossom islands before the gate
  b.rect(297, G - 5, 304, G - 3, D.GROUND);
  b.set(299, G - 6, D.CHECKPOINT);
  b.ground(308, 340, G - 1);
  b.finish(314, G - 1);
  b.decorate([D.DECO_FLOWER, D.DECO_GRASS, D.DECO_BUSH, D.DECO_FLOWER, D.DECO_LAMP], 3, 13);
  return b.build();
}

function map13(): MapData {
  // 네온 시티 — cyberpunk rooftop chase: hanging signs, hologram steps, a skybridge over a back alley.
  const b = new Builder(370, 24);
  const G = 19;
  b.ground(0, 16, G);
  b.set(3, G - 1, D.START);
  b.row(16, 30, G, D.CONVEYOR_R);
  b.ground(30, 42, G);
  b.set(32, G - 1, D.CHECKPOINT);
  b.set(37, G - 1, D.SPIKE_UP);
  // --- climb the towers over hanging signs
  b.row(43, 46, G - 2, D.PLATFORM);
  b.ground(48, 62, G - 4);
  b.set(51, G - 5, D.CHECKPOINT);
  b.set(57, G - 5, D.SPIKE_UP);
  b.row(64, 67, G - 6, D.PLATFORM);
  b.ground(69, 82, G - 7);
  b.set(77, G - 8, D.BOOST_R); // long jump between roofs
  b.ground(92, 108, G - 5);
  b.set(97, G - 6, D.CHECKPOINT);
  b.set(103, G - 6, D.SPIKE_UP);
  // --- hologram steps up to the skybridge; a miss drops into the slower back alley below it
  b.ground(108, 169, G - 1);
  b.row(110, 115, G - 6, D.BEAT_A);
  b.row(118, 123, G - 7, D.BEAT_B);
  b.rect(126, G - 6, 150, G - 4, D.BLOCK);
  b.row(134, 144, G - 6, D.CONVEYOR_R);
  b.set(132, G - 7, D.CHECKPOINT);
  b.set(139, G - 7, D.SPIKE_UP);
  b.set(128, G - 2, D.CHECKPOINT);
  b.row(132, 142, G - 1, D.CONVEYOR_L);
  b.set(146, G - 2, D.SPIKE_UP);
  b.set(158, G - 2, D.CHECKPOINT); // both routes meet here
  b.set(165, G - 2, D.JUMP_PAD);
  // --- up the megatower and down its signs
  b.ground(169, 187, G - 7);
  b.set(177, G - 8, D.CHECKPOINT);
  b.set(182, G - 8, D.SPIKE_UP);
  b.row(190, 195, G - 5, D.PLATFORM);
  b.row(198, 203, G - 3, D.PLATFORM);
  b.ground(206, 229, G - 5);
  b.set(210, G - 6, D.CHECKPOINT);
  b.row(214, 222, G - 5, D.CONVEYOR_L); // the one walkway that runs against you
  b.set(225, G - 6, D.BOOST_R);
  b.ground(238, 260, G - 4);
  b.set(243, G - 5, D.CHECKPOINT);
  b.set(250, G - 5, D.SPIKE_UP);
  b.set(251, G - 5, D.SPIKE_UP);
  // --- second hologram crossing: safe street below, a sign to climb back up
  b.ground(260, 279, G - 1);
  b.row(262, 274, G - 1, D.CONVEYOR_L);
  b.row(263, 268, G - 5, D.BEAT_B);
  b.row(271, 275, G - 5, D.BEAT_A);
  b.row(276, 279, G - 3, D.PLATFORM);
  // --- final sprint
  b.ground(279, 370, G - 4);
  b.set(284, G - 5, D.CHECKPOINT);
  b.set(291, G - 5, D.SPIKE_UP);
  b.row(298, 314, G - 4, D.CONVEYOR_R);
  b.set(306, G - 5, D.SPIKE_UP);
  b.set(318, G - 5, D.BOOST_R); // last burst to the line
  b.finish(344, G - 4);
  b.decorate([D.DECO_LAMP], 11, 17); // sparse, and nothing that could pass for a spike or an arrow
  return b.build();
}

function map14(): MapData {
  // 사막 유적 — crumbling bridges, pyramid steps and one slow ferry.
  const b = new Builder(340, 24);
  const G = 19;
  b.ground(0, 24, G);
  b.set(3, G - 1, D.START);
  b.set(14, G - 1, D.SPIKE_UP);
  b.row(24, 34, G, D.CRUMBLE); // first crumbling bridge: just keep running
  b.ground(34, 48, G);
  b.set(36, G - 1, D.CHECKPOINT);
  b.set(41, G - 1, D.SPIKE_UP);
  b.ground(48, 54, G - 2, D.BLOCK); // pyramid steps
  b.ground(54, 60, G - 4, D.BLOCK);
  b.ground(60, 72, G - 6, D.BLOCK);
  b.set(65, G - 7, D.CHECKPOINT);
  b.set(69, G - 7, D.SPIKE_UP); // past the landing spot of the last step
  b.ground(72, 78, G - 4, D.BLOCK);
  b.ground(78, 84, G - 2, D.BLOCK);
  b.ground(84, 98, G);
  b.set(86, G - 1, D.CHECKPOINT);
  b.rect(91, G - 2, 93, G, D.BLOCK); // first broken column (no spikes: players land here from the pyramid)
  b.row(101, 106, G - 2, D.CRUMBLE);
  b.row(109, 114, G - 4, D.CRUMBLE);
  b.ground(117, 136, G - 5);
  b.set(121, G - 6, D.CHECKPOINT);
  b.set(127, G - 6, D.SPIKE_UP);
  b.ground(140, 152, G - 2);
  b.set(145, G - 3, D.CHECKPOINT);
  b.mover(153, G - 2, 5, 'x', 4, 1); // sand ferry: both gaps stay within 1-5 tiles, so nobody has to wait
  b.ground(163, 188, G - 2);
  b.set(168, G - 3, D.CHECKPOINT);
  b.rect(174, G - 4, 176, G - 2, D.BLOCK); // broken columns
  b.rect(181, G - 5, 183, G - 2, D.BLOCK);
  b.row(188, 193, G - 2, D.CRUMBLE); // the bridge has already lost its middle
  b.row(195, 200, G - 2, D.CRUMBLE);
  b.ground(200, 214, G - 2);
  b.set(202, G - 3, D.CHECKPOINT);
  b.set(211, G - 3, D.JUMP_PAD);
  b.ground(215, 232, G - 8); // the pad drops you around x 220: keep it clear
  b.set(224, G - 9, D.CHECKPOINT);
  b.row(235, 241, G - 6, D.CRUMBLE);
  b.row(244, 250, G - 4, D.CRUMBLE);
  b.ground(253, 340, G - 2);
  b.set(259, G - 3, D.CHECKPOINT);
  b.set(265, G - 3, D.SPIKE_UP);
  b.rect(275, G - 4, 277, G - 2, D.BLOCK);
  b.set(289, G - 3, D.SPIKE_UP);
  b.set(290, G - 3, D.SPIKE_UP);
  b.finish(306, G - 2);
  b.decorate([D.DECO_BUSH, D.DECO_GRASS, D.DECO_ROCK], 5, 23);
  return b.build();
}

function map15(): MapData {
  // 심해 유적 — portals through the sea walls, a jump pad and crumbling coral.
  const b = new Builder(350, 24);
  const G = 19;
  b.ground(0, 22, G);
  b.set(3, G - 1, D.START);
  b.set(13, G - 1, D.SPIKE_UP);
  b.ground(26, 74, G - 2);
  b.set(30, G - 3, D.CHECKPOINT);
  b.set(37, G - 3, D.SPIKE_UP);
  b.set(45, G - 3, D.PORTAL_A); // touching the wall: a jump over it slides back down into it
  b.rect(46, 0, 52, G - 2, D.GROUND); // sea wall: only the portal goes through
  b.col(46, G - 7, G - 2, D.BLOCK); // ruin pillars frame both portals
  b.col(51, G - 7, G - 2, D.BLOCK);
  b.set(54, G - 3, D.PORTAL_A);
  b.set(58, G - 3, D.CHECKPOINT);
  b.set(66, G - 3, D.SPIKE_UP);
  b.row(77, 82, G - 4, D.PLATFORM);
  b.row(85, 90, G - 6, D.PLATFORM);
  b.ground(93, 112, G - 8);
  b.set(97, G - 9, D.CHECKPOINT);
  b.set(104, G - 9, D.SPIKE_UP);
  b.ground(116, 126, G - 5);
  b.ground(130, 153, G - 2);
  b.set(135, G - 3, D.CHECKPOINT);
  b.set(142, G - 3, D.SPIKE_UP);
  b.set(149, G - 3, D.JUMP_PAD);
  b.ground(153, 178, G - 8);
  b.set(161, G - 9, D.CHECKPOINT); // past the pad's landing spot (~158)
  b.set(169, G - 9, D.PORTAL_B);
  b.rect(170, 0, 178, G - 8, D.GROUND);
  b.col(170, G - 13, G - 8, D.BLOCK);
  b.ground(178, 211, G - 1); // the second portal drops you to the sea floor
  b.col(177, G - 6, G - 1, D.BLOCK);
  b.set(181, G - 2, D.PORTAL_B);
  b.set(185, G - 2, D.CHECKPOINT);
  b.set(192, G - 2, D.SPIKE_UP);
  b.set(202, G - 2, D.SPIKE_UP);
  b.set(203, G - 2, D.SPIKE_UP);
  b.row(214, 220, G - 3, D.CRUMBLE); // coral steps
  b.row(223, 229, G - 5, D.CRUMBLE);
  b.ground(232, 252, G - 6);
  b.set(236, G - 7, D.CHECKPOINT);
  b.set(243, G - 7, D.SPIKE_UP);
  b.ground(256, 266, G - 4);
  b.ground(270, 302, G - 2);
  b.set(275, G - 3, D.CHECKPOINT);
  b.set(282, G - 3, D.SPIKE_UP);
  b.rect(292, G - 4, 294, G - 2, D.BLOCK); // broken pillar
  b.row(304, 310, G - 2, D.CRUMBLE); // last coral bridge
  b.ground(312, 350, G - 2);
  b.set(321, G - 3, D.SPIKE_UP);
  b.finish(331, G - 2);
  b.decorate([D.DECO_GRASS, D.DECO_MUSHROOM, D.DECO_ROCK, D.DECO_GRASS], 5, 31);
  return b.build();
}

function map16(): MapData {
  // 네온 외곽 — the long run in from the badlands: toll gate, scrap yard, flyover, power station, city highway.
  const b = new Builder(580, 26);
  const G = 21;
  // --- 1. old toll gate and the cracked highway
  b.ground(0, 32, G);
  b.set(3, G - 1, D.START);
  b.rect(12, G - 2, 14, G, D.BLOCK); // toll booth
  b.row(16, 26, G - 5, D.PLATFORM); // gate roof: a dry line over the spike
  b.set(23, G - 1, D.SPIKE_UP);
  b.row(32, 40, G, D.CRUMBLE);
  b.ground(40, 48, G);
  b.set(42, G - 1, D.CHECKPOINT);
  b.row(51, 56, G - 1, D.CRUMBLE); // broken slabs, one step higher each
  b.row(59, 64, G - 2, D.CRUMBLE);
  b.row(67, 72, G - 3, D.CRUMBLE);
  b.ground(75, 93, G - 3);
  b.set(79, G - 4, D.CHECKPOINT);
  b.set(84, G - 4, D.SPIKE_UP); // early enough that a late jump still lands before the gap
  b.ground(96, 154, G);
  b.set(102, G - 1, D.CHECKPOINT);
  // --- 2. scrap yard: stacked containers, then the crane pad
  b.rect(112, G - 2, 118, G, D.BLOCK);
  b.rect(118, G - 4, 124, G, D.BLOCK);
  b.rect(124, G - 2, 128, G, D.BLOCK); // the dip between the stacks is always climbable
  b.rect(128, G - 5, 134, G, D.BLOCK);
  b.set(140, G - 1, D.CHECKPOINT);
  b.set(150, G - 1, D.JUMP_PAD);
  b.ground(154, 168, G - 6, D.BLOCK); // the pad drops you around x 159: keep it clear
  b.set(163, G - 7, D.CHECKPOINT);
  b.ground(168, 174, G - 4, D.BLOCK);
  b.ground(174, 180, G - 2, D.BLOCK);
  b.ground(180, 206, G);
  b.set(183, G - 1, D.CHECKPOINT);
  b.row(187, 198, G, D.CONVEYOR_L); // scrap belt running against you
  b.set(193, G - 1, D.SPIKE_UP);
  // --- 3. flyover: the fast deck and its billboards above, the slow old road below
  b.ground(206, 212, G - 2);
  b.ground(212, 218, G - 4);
  b.ground(218, 238, G - 6);
  b.set(220, G - 7, D.CHECKPOINT);
  b.row(224, 232, G - 6, D.CONVEYOR_R);
  b.set(234, G - 7, D.BOOST_R);
  b.ground(238, 322, G);
  b.rect(247, G - 6, 266, G - 4, D.GROUND);
  b.set(257, G - 7, D.CHECKPOINT);
  b.row(269, 274, G - 8, D.PLATFORM); // billboards
  b.row(277, 282, G - 9, D.PLATFORM);
  b.row(285, 290, G - 8, D.PLATFORM);
  b.rect(293, G - 6, 312, G - 4, D.GROUND);
  b.set(298, G - 7, D.CHECKPOINT);
  b.set(308, G - 7, D.BOOST_R);
  b.set(254, G - 1, D.CHECKPOINT); // old road
  b.row(259, 267, G, D.CONVEYOR_L);
  b.set(263, G - 1, D.SPIKE_UP); // under the deck, never under the billboards
  b.rect(283, G - 2, 285, G, D.BLOCK);
  b.set(292, G - 1, D.CHECKPOINT);
  b.row(296, 306, G, D.CONVEYOR_L);
  b.set(318, G - 1, D.JUMP_PAD); // back up to the highway
  // --- 4. power station: land on the switch, the red wall opens and the blue bridge appears
  b.ground(322, 352, G - 6);
  b.set(331, G - 7, D.CHECKPOINT); // both roads meet here
  b.row(340, 346, G - 7, D.SWITCH); // wide enough that a full jump still lands on it
  b.rect(349, 0, 351, G - 6, D.SW_RED);
  b.ground(352, 367, G - 1); // safe trench under the bridge
  b.row(352, 356, G - 6, D.SW_BLUE);
  b.row(359, 363, G - 7, D.SW_BLUE);
  b.row(363, 367, G - 4, D.PLATFORM); // way out of the trench
  b.ground(367, 385, G - 6);
  b.set(370, G - 7, D.CHECKPOINT);
  b.set(376, G - 7, D.SPIKE_UP);
  b.mover(382, G - 7, 3, 'y', -4, 4); // lift with solid ground under it, back every 2 s
  b.ground(385, 402, G - 11);
  b.set(389, G - 12, D.CHECKPOINT);
  b.set(394, G - 12, D.SPIKE_UP);
  b.row(405, 410, G - 10, D.PLATFORM); // cable racks down
  b.row(413, 418, G - 8, D.PLATFORM);
  // --- 5. last highway towards the city lights
  b.ground(421, 452, G - 6);
  b.set(425, G - 7, D.CHECKPOINT);
  b.row(431, 443, G - 6, D.CONVEYOR_R);
  b.set(437, G - 7, D.SPIKE_UP);
  b.row(452, 460, G - 6, D.CRUMBLE);
  b.ground(460, 472, G - 6);
  b.set(463, G - 7, D.CHECKPOINT);
  b.ground(476, 495, G - 4);
  b.set(484, G - 5, D.SPIKE_UP);
  b.set(485, G - 5, D.SPIKE_UP);
  b.ground(498, 536, G - 2);
  b.set(502, G - 3, D.CHECKPOINT);
  b.rect(508, G - 4, 510, G - 2, D.BLOCK); // road block
  b.row(518, 530, G - 2, D.CONVEYOR_R);
  b.set(532, G - 3, D.BOOST_R); // last leap; the ditch below is shallow and safe
  b.ground(536, 546, G + 1);
  b.ground(546, 580, G - 2);
  b.finish(558, G - 2);
  b.decorate([D.DECO_ROCK, D.DECO_BUSH, D.DECO_LAMP], 9, 37);
  return b.build();
}

export const OFFICIAL_MAPS: OfficialMap[] = [
  { id: 'off-first-dash', settings: { name: '첫 질주', description: '기본 조작을 익히기 좋은 초원 코스. 점프 발판과 체크포인트를 경험해 보세요.', difficulty: 1, theme: 'meadow', bgm: 'breeze', airJumps: 0, dashes: 0 }, data: map1() },
  { id: 'off-brawl-8', settings: { name: '8인 난투', description: '8명이 한꺼번에 달리는 넓은 초원 난투 코스. 추월과 역전이 끊이지 않아요.', difficulty: 1, theme: 'meadow', bgm: 'rush', airJumps: 0, dashes: 0 }, data: map7() },
  { id: 'off-mushroom-cave', settings: { name: '버섯 동굴', description: '낮은 천장과 매달린 가시를 조심하세요. 발판 위로 뛰어오르는 루트가 핵심.', difficulty: 2, theme: 'cave', bgm: 'twilight', airJumps: 0, dashes: 0 }, data: map2() },
  { id: 'off-starlight', settings: { name: '별빛 질주', description: '공중 점프가 허용되는 밤하늘 코스. 떠 있는 섬을 건너 결승선까지.', difficulty: 2, theme: 'night', bgm: 'twilight', airJumps: 1, dashes: 0 }, data: map6() },
  { id: 'off-lava-steps', settings: { name: '용암 계단', description: '움직이는 발판의 타이밍을 읽어야 하는 화산 코스.', difficulty: 3, theme: 'volcano', bgm: 'drive', airJumps: 0, dashes: 0 }, data: map3() },
  { id: 'off-ice-canyon', settings: { name: '얼음 협곡', description: '점프 발판으로 협곡을 오르내리는 수직 코스.', difficulty: 3, theme: 'ice', bgm: 'breeze', airJumps: 0, dashes: 0 }, data: map4() },
  { id: 'off-factory-line', settings: { name: '공장 라인', description: '정밀한 점프와 가시 회피. 실수 한 번이 순위를 바꿉니다.', difficulty: 4, theme: 'factory', bgm: 'drive', airJumps: 0, dashes: 0 }, data: map5() },
  { id: 'off-rush-intro', settings: { name: '러시 입문', description: 'Shift로 러시 대시! 금간 벽을 부수고, 대시 패널과 러시 오브로 넓은 구멍을 건너 보세요.', difficulty: 2, theme: 'meadow', bgm: 'rush', airJumps: 0, dashes: 1 }, data: map8() },
  { id: 'off-switch-factory', settings: { name: '스위치 공장', description: 'ON/OFF 스위치로 빨강·파랑 블록을 바꾸고, 박자에 맞춰 비트 블록을 건너는 퍼즐 공장.', difficulty: 3, theme: 'factory', bgm: 'drive', airJumps: 0, dashes: 0 }, data: map9() },
  { id: 'off-portal-cave', settings: { name: '포털 동굴', description: '무너지는 다리를 멈추지 말고 달리고, 포털로 바위 벽을 통과하세요.', difficulty: 3, theme: 'cave', bgm: 'twilight', airJumps: 0, dashes: 0 }, data: map10() },
  { id: 'off-rush-hour', settings: { name: '러시 아워', description: '모든 기믹이 총출동하는 화산 코스. 대시 한 번, 타이밍 한 번에 순위가 갈립니다.', difficulty: 5, theme: 'volcano', bgm: 'drive', airJumps: 0, dashes: 1 }, data: map11() },
  { id: 'off-sakura-garden', settings: { name: '벚꽃 하늘정원', description: '30초 단거리! 2단 점프로 꽃잎이 날리는 하늘 정원을 건너요.', difficulty: 1, theme: 'sakura', bgm: 'breeze', airJumps: 1, dashes: 0 }, data: map12() },
  { id: 'off-neon-city', settings: { name: '네온 시티', description: '30초 단거리! 홀로그램 발판과 스카이브리지를 넘어 사이버펑크 옥상을 질주해요.', difficulty: 2, theme: 'neon', bgm: 'drive', airJumps: 0, dashes: 0 }, data: map13() },
  { id: 'off-desert-ruins', settings: { name: '사막 유적', description: '30초 단거리! 무너지는 다리에서는 멈추지 말고 달리세요.', difficulty: 2, theme: 'desert', bgm: 'rush', airJumps: 0, dashes: 0 }, data: map14() },
  { id: 'off-deep-sea', settings: { name: '심해 유적', description: '30초 단거리! 포털로 바다 벽을 통과하고 유적을 빠져나가요.', difficulty: 2, theme: 'abyss', bgm: 'twilight', airJumps: 0, dashes: 0 }, data: map15() },
  { id: 'off-neon-outskirts', settings: { name: '네온 외곽', description: '50초 장거리! 버려진 톨게이트와 고철 야적장, 무너진 고가도로를 지나 멀리 빛나는 도시로 달려요.', difficulty: 2, theme: 'outskirts', bgm: 'drive', airJumps: 0, dashes: 0 }, data: map16() },
];
