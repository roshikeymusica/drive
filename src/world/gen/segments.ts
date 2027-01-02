import { RACE } from '../../config/race';
import { hash } from '../../core/random';

/**
 * 길을 나누는 구간. 구간과 구간이 만나는 경계마다 구조물이 하나씩 놓인다.
 * 경계는 SEGMENT 간격에서 시드로 앞뒤로 밀려서, 구조물 사이의 거리가 1.3~3.3km 로 들쭉날쭉하다.
 */
export const SEGMENT = 2400;
/** 경계가 밀리는 범위. 옆 경계와 뒤바뀌거나 너무 붙지 않는 만큼이다 */
const SHIFT = [-450, 450] as const;
/** 결승선 앞의 경계는 덜 밀어서 코스 길이를 9~10km 쯤으로 맞춘다 */
const FINISH_SHIFT = [-600, 0] as const;

/** 구간 k 가 시작하는 z */
export function borderAt(seed: number, k: number): number {
  if (k === 0) return 0; // 출발점
  const [a, b] = k === RACE.finish.gate ? FINISH_SHIFT : SHIFT;
  return k * SEGMENT + Math.round(a + (b - a) * hash(seed, k, 0, 24));
}
