import { LANE_WIDTH } from '../world/gen/width';

export type Level = 'easy' | 'normal' | 'hard';

/**
 * AI 의 시작값. 난이도는 실력의 범위와 부스트를 놓치는 정도만 바꾼다.
 * 플레이어의 위치를 보고 빨라지거나 느려지지 않는다.
 */
export const LEVELS: Record<Level, {
  name: string;
  /** 커브에서 접지를 얼마나 끝까지 쓰는지 */
  skill: readonly [number, number];
  /** 커브를 잘못 보고 빨리 들어가는 확률 */
  slip: readonly [number, number];
  /** 부스트를 쓸 수 있게 된 뒤 쓰기까지 (초) */
  boostDelay: readonly [number, number];
  /** 쓸 기회를 한 번 놓치는 확률 */
  boostMiss: number;
}> = {
  easy: { name: '쉬움', skill: [0.42, 0.58], slip: [0.05, 0.14], boostDelay: [0.8, 4], boostMiss: 0.3 },
  normal: { name: '보통', skill: [0.58, 0.76], slip: [0.03, 0.08], boostDelay: [0.1, 0.8], boostMiss: 0 },
  hard: { name: '어려움', skill: [0.78, 0.95], slip: [0.01, 0.04], boostDelay: [0, 0.3], boostMiss: 0 },
};

export const AI = {
  count: 11,
  /** 달릴 수 있는 차로의 한가운데. 레이스에서는 반대쪽 차로도 쓴다 */
  lanes: [-2.5, -1.5, -0.5, 0.5, 1.5, 2.5].map((n) => n * LANE_WIDTH),
  /** 운전 판단을 하는 간격 (물리 계산 횟수) */
  think: 4,
  /** 부스트를 쓰기 전에 급커브가 없어야 하는 앞쪽 거리 */
  clear: 150,
  /** 막혀서 이만큼 못 움직이면 R 처럼 복귀한다 (초) */
  stuck: 2.5,
} as const;

/** 이름과 차 색. 빨강은 내 차라서 쓰지 않는다 */
export const DRIVERS: readonly { name: string; color: readonly [number, number, number] }[] = [
  { name: '하늘', color: [0.05, 0.22, 0.6] },
  { name: '유자', color: [0.85, 0.5, 0.02] },
  { name: '이끼', color: [0.04, 0.2, 0.07] },
  { name: '소금', color: [0.75, 0.74, 0.7] },
  { name: '먹물', color: [0.018, 0.018, 0.022] },
  { name: '안개', color: [0.25, 0.28, 0.32] },
  { name: '보라', color: [0.18, 0.05, 0.38] },
  { name: '민트', color: [0.12, 0.5, 0.4] },
  { name: '벚꽃', color: [0.75, 0.3, 0.42] },
  { name: '모래', color: [0.45, 0.32, 0.17] },
  { name: '남색', color: [0.012, 0.03, 0.13] },
];
