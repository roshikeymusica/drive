/** 레이스 규칙의 수치. 조작감(tuning.ts)과 달리 게임 안에서 바꿀 수 없다. 길이는 m, 시간은 초 */
export const RACE = {
  /** 출발선의 z */
  start: 100,
  /** 결승선은 gate 번째 구조물이 놓인 경계보다 이만큼 앞(from ~ to)에서 가장 곧은 곳에 둔다 */
  finish: { gate: 4, from: 300, to: 120 },
  /** Custom Match 에서 고를 수 있는 결승선까지의 거리 */
  goal: {
    min: 3000,
    max: 50000,
    /** 버튼으로 바꾸는 간격 */
    step: 1000,
    /**
     * 결승선 자리의 조건. 앞뒤 straight 안은 bend 보다 덜 굽고, 급커브(corner), 구조물(site), 언덕(hop), 발판(pad), 공사 구간(works)에서 그만큼 떨어져야 한다.
     * 굽은 길뿐인 맵에서 너무 멀리 가지 않게, 입력한 곳에서 reach 안에 없으면 다음 조건으로 넘어간다
     */
    fits: [
      { reach: 400, straight: 60, bend: 1 / 700, corner: 150, site: 60, hop: 170, pad: 100, works: 100 },
      { reach: 900, straight: 45, bend: 1 / 450, corner: 90, site: 45, hop: 130, pad: 70, works: 60 },
      { reach: 4000, straight: 40, bend: 1 / 320, corner: 60, site: 40, hop: 120, pad: 60, works: 40 },
    ],
  },
  /** 출발선과 결승선 사이에 있어야 하는 급커브 길이의 합. 부스트를 두 번쯤 채울 수 있는 만큼이다. 긴 코스는 기본 코스 길이마다 이만큼 있다 */
  minSharp: 1500,
  /** 출발 자리: 3열 × 4줄, 앞뒤 간격 */
  columns: 3,
  rows: 4,
  gap: 9,
  countdown: 3,
  /** 도로로 복귀한 뒤 시동이 꺼져 있는 시간 */
  stall: 1,
  /** 드리프트로 채워 쓰는 부스트 */
  boost: {
    /** 바를 가득 채우는 드리프트 거리 */
    distance: 700,
    seconds: 4,
    /** 엔진이 낼 수 있는 최고 속도와 가속력이 몇 배가 되는지 */
    topSpeed: 1.12,
    power: 2,
    /** 이보다 느리거나 덜 미끄러지면 채우지 않는다 (m/s, 도) */
    minSpeed: 60 / 3.6,
    minSlip: 10,
    /** 쓰는 동안 넓어지는 시야각(도)과 떨림. 카메라 흔들림 설정만큼만 적용한다 */
    fov: 9,
    shake: 0.014,
  },
  /** 밟으면 부스트 바가 차는 발판 (Free 에는 없다) */
  pad: {
    /** 바가 차는 정도 */
    charge: 0.25,
    /** 발판 하나가 들어가는 간격 */
    every: 1600,
    /** 출발선과 결승선에서 이만큼은 비워 둔다 */
    start: 500,
    finish: 300,
    halfWidth: 1.6,
    halfLength: 3.5,
  },
  /** 차로를 막은 공사 구간 (Free 에는 없다). 출발선과 결승선에서 떨어진 거리 */
  works: { count: 2, start: 900, finish: 500 },
} as const;
