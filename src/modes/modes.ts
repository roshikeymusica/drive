import type * as THREE from 'three';

export type ModeId = 'free' | 'ai' | 'duel';

export interface ModeInfo {
  id: ModeId;
  name: string;
  about: string;
  /** false 면 메인 화면에서 "준비 중"으로 막는다 */
  ready: boolean;
}

/** 메인 화면에 나오는 순서 */
export const MODES: readonly ModeInfo[] = [
  { id: 'free', name: 'Free', about: '노을 지는 길을 마음껏 달려요', ready: true },
  { id: 'ai', name: 'AI Match', about: 'AI 11대와 순위를 겨뤄요', ready: false },
  { id: 'duel', name: 'Duel Match', about: '친구나 AI 와 일대일로 겨뤄요', ready: false },
];

/** 한 프레임 동안 모드가 알아야 하는 것. px, pz 는 원점을 뺀 화면용 좌표 */
export interface Frame {
  px: number;
  y: number;
  pz: number;
  speed: number;
  dt: number;
}

/**
 * 지금 하고 있는 것 하나(메인 화면이나 모드).
 * 물리와 그리기는 main.ts 의 루프를 같이 쓰고, 여기에는 저마다 다른 규칙과 화면만 둔다.
 */
export interface Play {
  readonly id: ModeId | 'title';
  /** 차를 몰 수 있는지. 아니면 메뉴도 열리지 않고 엔진 소리도 나지 않는다 */
  readonly drive: boolean;
  enter(): void;
  leave(): void;
  update(f: Frame): void;
  /** 있으면 차를 따라가는 카메라 대신 이것이 카메라를 놓는다 */
  shoot?(camera: THREE.PerspectiveCamera, f: Frame): void;
  /** 게임패드로 고르기: 위, 아래, 결정 */
  pick?(step: -1 | 1 | 'ok'): void;
}
