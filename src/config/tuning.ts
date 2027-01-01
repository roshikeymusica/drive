/**
 * 조작감 수치는 전부 이 파일에 있다.
 * 게임 안에서 ` 키를 누르면 나오는 패널도 이 목록으로 만들어진다.
 *
 * 각 줄: [기본값, 최소, 최대, 간격, 패널에 보일 이름]
 * 길이는 미터, 시간은 초, 속도는 m/s(3.6을 곱하면 km/h), 각도는 도.
 */
type Def = readonly [value: number, min: number, max: number, step: number, label: string];

export const TUNING_DEFS = {
  '속도': {
    topSpeed: [75, 20, 130, 1, '최고 속도 (m/s)'],
    enginePower: [12, 3, 30, 0.5, '가속력'],
    brakePower: [26, 5, 50, 1, '브레이크'],
    coastDrag: [4, 0, 15, 0.25, '발 뗐을 때 감속'],
    reverseSpeed: [14, 3, 30, 1, '후진 최고 속도 (m/s)'],
  },
  '핸들': {
    steerIn: [4.5, 1, 15, 0.1, '꺾이는 빠르기'],
    steerOut: [7, 1, 20, 0.1, '돌아오는 빠르기'],
    steerHighSpeedSlow: [0.45, 0, 0.9, 0.05, '고속에서 둔해지는 정도'],
    steerLowAngle: [32, 10, 50, 1, '저속 최대 꺾임 (도)'],
    corneringGrip: [19, 5, 45, 0.5, '코너링 힘'],
    maxYawRate: [1.5, 0.5, 4, 0.05, '최대 회전 속도'],
    yawResponse: [9, 2, 25, 0.5, '회전 반응'],
    gripAlign: [10, 2, 25, 0.5, '타이어 접지'],
  },
  '드리프트': {
    driftMinSpeed: [8, 2, 30, 0.5, '시작 가능 속도 (m/s)'],
    driftAngle: [44, 15, 75, 1, '최대 미끄럼 각도 (도)'],
    driftCoastAngle: [0.45, 0, 1, 0.05, '가속 안 할 때 각도 비율'],
    driftSpring: [3.2, 0.5, 8, 0.1, '각도가 잡히는 빠르기'],
    driftTurn: [25, 5, 60, 0.5, '드리프트 회전력'],
    driftDrag: [7, 0, 25, 0.5, '드리프트 중 감속'],
    driftExitAngle: [7, 1, 20, 0.5, '끝나는 각도 (도)'],
    driftRecover: [3.5, 0.5, 12, 0.1, '접지 회복 빠르기'],
    handbrakeDrag: [5, 0, 30, 0.5, 'Space 감속'],
  },
  '땅': {
    gravity: [16, 5, 40, 0.5, '중력'],
    offroadGrip: [0.72, 0.2, 1, 0.01, '길 밖 접지'],
    offroadDrag: [5, 0, 20, 0.5, '길 밖 감속'],
    railScrub: [0.5, 0, 2, 0.05, '가드레일 마찰'],
  },
  '충돌': {
    treeBreakSpeed: [7, 1, 30, 0.5, '나무가 부러지는 속도 (m/s)'],
    treeLoss: [3.5, 0, 20, 0.5, '나무에 잃는 속도 (m/s)'],
    rockBounce: [0.25, 0, 1, 0.05, '바위에 튕기는 정도'],
  },
  '카메라': {
    camDistance: [5.6, 3, 12, 0.1, '거리'],
    camHeight: [1.9, 0.8, 6, 0.05, '높이'],
    camSpeedPull: [1.3, 0, 5, 0.1, '고속에서 멀어지는 정도'],
    camFollow: [5.5, 1, 15, 0.1, '따라도는 빠르기'],
    camDriftLook: [0.65, 0, 1, 0.05, '드리프트 때 진행 방향 보기'],
    fovBase: [58, 40, 80, 1, '기본 시야각'],
    fovSpeedAdd: [28, 0, 50, 1, '고속 시야각 증가'],
    shake: [1, 0, 4, 0.05, '흔들림'],
    motionBlur: [1, 0, 3, 0.05, '모션 블러'],
  },
  '차체': {
    bodyRoll: [0.28, 0, 1, 0.01, '좌우 기울기'],
    bodyPitch: [0.16, 0, 1, 0.01, '앞뒤 기울기'],
  },
} as const satisfies Record<string, Record<string, Def>>;

type Groups = typeof TUNING_DEFS;
type KeyOf<G> = G extends unknown ? keyof G : never;
export type TuningKey = KeyOf<Groups[keyof Groups]>;
export type Tuning = Record<TuningKey, number>;

export function defaultTuning(): Tuning {
  const out: Record<string, number> = {};
  for (const group of Object.values(TUNING_DEFS)) {
    for (const [key, def] of Object.entries(group)) out[key] = def[0];
  }
  return out as Tuning;
}
