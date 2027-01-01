/** 레이스 규칙의 수치. 조작감(tuning.ts)과 달리 게임 안에서 바꿀 수 없다. 길이는 m, 시간은 초 */
export const RACE = {
  /** 출발선의 z */
  start: 100,
  /** 결승선은 이 사이(네 번째 구조물 앞)에서 가장 곧은 곳에 둔다 */
  finish: [9300, 9480],
  /** 출발 자리: 3열 × 4줄, 앞뒤 간격 */
  columns: 3,
  rows: 4,
  gap: 9,
  countdown: 3,
  /** 도로로 복귀한 뒤 시동이 꺼져 있는 시간 */
  stall: 1.5,
} as const;
