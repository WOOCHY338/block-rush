// The playable tutorial: a short, forgiving course that teaches one thing at a time.
// Not an official map on purpose — it has no records, plays or rewards and never shows up in map lists.
import { T, TILE } from './tiles.ts';
import { Builder } from './officialMaps.ts';
import { P } from './physics.ts';
import type { MapData } from './map.ts';

export const TUTORIAL_DASHES = 1;

export type TutorialKey = 'move' | 'jump' | 'dash';

export interface TutorialStep {
  id: string;
  /** first tile column of the step */
  x: number;
  title: string;
  text: string;
  /** controls to show as key caps / touch buttons */
  keys: TutorialKey[];
  /** shown instead of `text` after dying twice in this step */
  tip: string;
}

const G = 19;
/** Flat stretch where the coach runs ahead (tiles). */
export const COACH = { from: 178, to: 250 };

export const TUTORIAL_STEPS: TutorialStep[] = [
  { id: 'move', x: 0, title: '달리기', text: '오른쪽으로 달려 보세요. 먼저 결승선에 닿는 사람이 이겨요!', keys: ['move'], tip: '오른쪽으로 계속 달려 보세요.' },
  { id: 'jump', x: 16, title: '점프', text: '블록을 뛰어넘고 구멍도 건너 보세요.', keys: ['jump'], tip: '구멍 끝에 거의 다 왔을 때 점프하면 넉넉히 건너요.' },
  { id: 'high', x: 42, title: '높이 점프', text: '점프를 길게 누르면 더 높이 뛰어요. 높은 벽을 넘어 보세요.', keys: ['jump'], tip: '벽에 붙기 조금 전에 점프를 꾹 누르고 있으세요.' },
  { id: 'spike', x: 64, title: '가시와 체크포인트', text: '가시에 닿으면 마지막 깃발에서 다시 시작해요. 뛰어넘으세요!', keys: ['jump'], tip: '달리면서 가시 한 칸 앞에서 점프하세요. 멈췄다 뛰면 짧아요.' },
  { id: 'pad', x: 92, title: '점프 발판', text: '발판을 밟으면 저절로 높이 튀어 올라요. 그대로 오른쪽으로!', keys: ['move'], tip: '튀어 오르는 동안에도 오른쪽을 계속 누르세요.' },
  { id: 'dash', x: 120, title: '러시 대시', text: '금 간 벽 앞에서 대시로 뚫고 지나가세요!', keys: ['dash'], tip: '벽을 바라보고 대시 키를 한 번 누르세요. 땅에 닿으면 다시 충전돼요.' },
  { id: 'gap', x: 144, title: '점프 + 대시', text: '넓은 구멍은 점프한 다음 공중에서 대시하면 건널 수 있어요.', keys: ['jump', 'dash'], tip: '구멍 끝에서 점프하고, 가장 높이 떴을 때 오른쪽을 누른 채 대시하세요.' },
  { id: 'draft', x: 172, title: '차지 대시', text: '코치 뒤에 바짝 붙어 달리면 게이지가 차고, 저절로 빨라져요. 역전해 보세요!', keys: ['move'], tip: '앞사람 바로 뒤에서 멈추지 말고 달리세요.' },
  { id: 'finish', x: 258, title: '결승선', text: '이제 다 배웠어요. 결승선까지 달리세요!', keys: ['move'], tip: '오른쪽 결승선에 닿으면 끝이에요.' },
];

export function tutorialMap(): MapData {
  const b = new Builder(282, 24);
  // 1. run
  b.ground(0, 29, G);
  b.set(3, G - 1, T.START);
  b.set(9, G - 1, T.DECO_SIGN);
  // 2. jump: a step, then a small gap
  b.set(18, G - 1, T.CHECKPOINT);
  b.rect(23, G - 1, 25, G, T.BLOCK);
  b.ground(32, 64, G);
  // 3. hold to jump higher
  b.set(43, G - 1, T.CHECKPOINT);
  b.rect(52, G - 3, 55, G, T.BLOCK);
  // 4. spikes
  b.ground(64, 104, G);
  b.set(66, G - 1, T.CHECKPOINT);
  b.set(75, G - 1, T.SPIKE_UP);
  b.set(84, G - 1, T.SPIKE_UP);
  b.set(85, G - 1, T.SPIKE_UP);
  // 5. jump pad up to a ledge that cannot be reached with a normal jump
  b.set(93, G - 1, T.CHECKPOINT);
  b.set(100, G - 1, T.JUMP_PAD);
  b.ground(104, 116, G - 6);
  b.ground(116, 158, G);
  // 6. rush dash through a cracked wall
  b.set(122, G - 1, T.CHECKPOINT);
  b.rect(132, G - 7, 134, G, T.CRACKED);
  // 7. jump + dash over a gap that is too wide for a plain jump
  b.set(146, G - 1, T.CHECKPOINT);
  b.ground(168, 282, G);
  // 8. flat road behind the coach, then the finish
  b.set(173, G - 1, T.CHECKPOINT);
  b.set(259, G - 1, T.CHECKPOINT);
  b.finish(272, G);
  b.decorate([T.DECO_GRASS, T.DECO_FLOWER, T.DECO_GRASS, T.DECO_BUSH], 4, 11);
  return b.build();
}

/** Index of the step at a hitbox position (px). */
export function tutorialStepAt(px: number): number {
  const tx = (px + P.W / 2) / TILE;
  let i = 0;
  while (i + 1 < TUTORIAL_STEPS.length && tx >= TUTORIAL_STEPS[i + 1].x) i++;
  return i;
}

export const COACH_Y = G * TILE - P.H;

/** One tick of the coach: runs just ahead of the learner, waits for them, stops at the end of the road. */
export function coachStep(coachX: number, playerX: number): number {
  const ahead = coachX - playerX;
  if (playerX < (COACH.from - 5) * TILE || ahead > 4.5 * TILE || coachX >= COACH.to * TILE) return coachX;
  return coachX + P.MAX_RUN;
}
