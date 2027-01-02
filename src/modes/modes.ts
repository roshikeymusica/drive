import type * as THREE from 'three';
import type { CarInput, CarState, Ground } from '../vehicle/physics';
import type { Rival } from './field';
import type { PickStep } from '../ui/picker';
import type { Course, Pose } from '../world/gen/course';

export type ModeId = 'free' | 'time' | 'ai' | 'duel' | 'custom';

export interface ModeInfo {
  id: ModeId;
  name: string;
  about: string;
  /** false 면 메인 화면에서 막는다 */
  ready: boolean;
  tag?: string;
}

/** 메인 화면에 나오는 순서 */
export const MODES: readonly ModeInfo[] = [
  { id: 'free', name: 'Free', about: '새로운 길을 마음껏 달려요', ready: true },
  { id: 'time', name: 'Time Match', about: '혼자 달려 내 최고 기록을 깨요', ready: true },
  { id: 'ai', name: 'AI Match', about: 'AI 11대와 순위를 겨뤄요', ready: true },
  { id: 'duel', name: 'Duel Match', about: '친구나 AI 와 일대일로 겨뤄요', ready: true },
  { id: 'custom', name: 'Custom Match', about: '차 수와 코스, 규칙을 마음대로 정해요', ready: true },
];

export const IDLE: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };

/** 한 프레임 동안 모드가 알아야 하는 것. x, z 는 화면 중심인 차의 자리, px, pz 는 거기서 원점을 뺀 화면용 좌표 */
export interface Frame {
  x: number;
  z: number;
  px: number;
  y: number;
  pz: number;
  speed: number;
  dt: number;
  /** 느린 화면에서도 그대로 흐르는 시간. dt 는 그만큼 느려진다 */
  real: number;
  /** 이 프레임의 시각 (ms) */
  now: number;
  /** 물리 상태가 그 시각보다 얼마나 앞의 것인지 (초) */
  behind: number;
}

/**
 * 지금 하고 있는 것 하나(메인 화면이나 모드).
 * 물리와 그리기는 main.ts 의 루프를 같이 쓰고, 여기에는 저마다 다른 규칙과 화면만 둔다.
 */
export interface Play {
  readonly id: ModeId | 'title';
  /** 레이스 규칙: 길 양쪽이 가드레일로 막힌 맵을 쓰고, 조작감은 기본값으로 고정한다 */
  readonly match: boolean;
  /** 지금 차를 몰 수 있는지. 아니면 메뉴도 열리지 않는다 */
  readonly drive: boolean;
  /** 엔진 소리가 나는지 */
  readonly engine: boolean;
  /** 메뉴를 열어도 멈추지 않는지 */
  readonly live?: boolean;
  /** 시간이 흐르는 빠르기. 없으면 1 */
  readonly rate?: number;
  /** 같이 달리는 상대 차들 */
  readonly rivals?: readonly Rival[];
  /** 화면의 중심이 되는 상대 차. 없으면 내 차 */
  readonly focus?: Rival | null;
  /** 곧 화면이 옮겨 갈 수 있어서 미리 만들어 둘 곳 */
  readonly ahead?: { x: number; z: number } | null;
  /** 출발선에서 결승선까지의 거리(m)로 정하고 싶은 값. 없거나 null 이면 기본 자리 */
  readonly distance?: number | null;
  /** 방장이 정한 결승선의 z. null 이면 기본 자리이고, 없으면 distance 로 찾는다 */
  readonly finishAt?: number | null | undefined;
  enter(): void;
  leave(): void;
  /** 새 맵이 깔렸을 때. 차를 놓을 자리를 돌려주면 거기서 시작한다 */
  mapped?(course: Course, seed: string, ground: Ground): Pose;
  /** 맵을 다 불러왔을 때 */
  ready?(): void;
  /** 누른 키 가운데 지금 쓸 수 있는 것만 남긴다 */
  control(keys: CarInput, car: CarState): CarInput;
  /** 물리 계산 한 번(1/120초)마다. 맵을 불러오는 동안에는 부르지 않는다 */
  step?(dt: number, car: CarState, keys: CarInput): void;
  /** 도로로 복귀할 자리. 쓰던 부스트는 이어진다. null 이면 지금은 할 수 없다 */
  respawn?(): Pose | null;
  update(f: Frame): void;
  /** 카메라를 직접 놓았으면 장면 번호(1부터). 0 이면 차를 따라가는 카메라를 쓴다 */
  shoot?(camera: THREE.PerspectiveCamera, f: Frame): number;
  /** 아무 키, 마우스, 게임패드 버튼이나 새로 눌렀을 때 */
  skip?(): void;
  /** 게임패드로 고르기: 위, 아래, 결정 */
  pick?(step: PickStep): void;
}
