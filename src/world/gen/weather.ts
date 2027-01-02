import { hash } from '../../core/random';

/** weight 는 뽑히는 비율(합이 1). 노을이면서 맑은 맵이 가장 자주 나온다. 수치는 모두 시작값 */
export const TIMES = {
  dusk: { name: '노을', weight: 0.5 },
  dawn: { name: '새벽', weight: 0.25 },
  night: { name: '밤', weight: 0.25 },
} as const;
export type TimeId = keyof typeof TIMES;

/** grip 은 커브 접지(corneringGrip)와 드리프트 회전력(driftTurn)에 곱한다. 내 차도 AI 도 같다 */
export const SKIES = {
  clear: { name: '맑음', weight: 0.6, grip: 1, note: '' },
  fog: { name: '안개', weight: 0.2, grip: 1, note: '멀리까지는 안 보여요' },
  rain: { name: '비', weight: 0.2, grip: 0.85, note: '길이 미끄러워요' },
} as const;
export type SkyId = keyof typeof SKIES;

export interface Weather { time: TimeId; sky: SkyId }

function pick<K extends string>(from: Record<K, { weight: number }>, r: number): K {
  const keys = Object.keys(from) as K[];
  let sum = 0;
  return keys.find((k) => r < (sum += from[k].weight)) ?? keys[0]!;
}

/** 시드가 고른 시간대와 날씨 */
export const weatherOf = (seed: number): Weather => ({
  time: pick(TIMES, hash(seed, 0, 0, 24)),
  sky: pick(SKIES, hash(seed, 0, 0, 25)),
});
