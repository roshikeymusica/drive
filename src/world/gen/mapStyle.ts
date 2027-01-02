import { hash } from '../../core/random';

/** 길을 이루는 모양. 실제 생김새는 road.ts 의 section() 에 있다 */
export const SECTION_KINDS = ['straight', 'gentle', 'medium', 's', 'drift', 'tighten', 'sweep', 'zigzag', 'hop'] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];

/** 잔물결 하나: [높이 폭(m), 오르내리는 간격(m)]. 둘을 겹쳐 길의 높낮이를 만든다 */
type Wave = readonly [height: number, length: number];

/** 맵의 성격. 길 모양이 뽑히는 비율과 높낮이를 정한다 */
export interface MapStyle {
  name: string;
  /** 준비 화면에 보이는 한마디 */
  about: string;
  /** 모양마다 뽑히는 비율. 합이 1 */
  mix: Readonly<Record<SectionKind, number>>;
  /** 가장 낮은 곳의 높이와, 크고 작은 오르내림 */
  base: number;
  waves: readonly [Wave, Wave];
}

/** 수치는 모두 시작값 */
export const MAP_STYLES = {
  mountain: {
    name: '산길', about: '급커브가 쉴 새 없이 이어져요',
    mix: { straight: 0.05, gentle: 0.06, medium: 0.2, s: 0.2, drift: 0.19, tighten: 0.14, sweep: 0.03, zigzag: 0.1, hop: 0.03 },
    base: 11, waves: [[56, 1100], [6, 320]],
  },
  highway: {
    name: '고속', about: '길고 빠른 커브를 시원하게 달려요',
    mix: { straight: 0.12, gentle: 0.27, medium: 0.22, s: 0.03, drift: 0.02, tighten: 0.04, sweep: 0.24, zigzag: 0.02, hop: 0.04 },
    base: 14, waves: [[30, 1400], [3, 400]],
  },
  coaster: {
    name: '롤러코스터', about: '오르막과 내리막이 계속돼요',
    mix: { straight: 0.04, gentle: 0.18, medium: 0.18, s: 0.09, drift: 0.07, tighten: 0.06, sweep: 0.08, zigzag: 0.05, hop: 0.25 },
    base: 10, waves: [[40, 700], [12, 260]],
  },
  mixed: {
    name: '종합', about: '여러 가지 길이 골고루 나와요',
    mix: { straight: 0.08, gentle: 0.16, medium: 0.18, s: 0.13, drift: 0.11, tighten: 0.09, sweep: 0.09, zigzag: 0.07, hop: 0.09 },
    base: 11, waves: [[44, 1100], [5, 340]],
  },
} as const satisfies Record<string, MapStyle>;
export type MapStyleId = keyof typeof MAP_STYLES;
export const MAP_STYLE_IDS = Object.keys(MAP_STYLES) as MapStyleId[];

/** 시드가 고른 성격. 넷이 같은 확률로 나온다 */
export const mapStyleId = (seed: number): MapStyleId => MAP_STYLE_IDS[Math.floor(hash(seed, 0, 0, 23) * MAP_STYLE_IDS.length)]!;
export const mapStyle = (seed: number): MapStyle => MAP_STYLES[mapStyleId(seed)];

/** r(0 이상 1 미만)에 맞는 모양을 비율대로 고른다 */
export function pickSection({ mix }: MapStyle, r: number): SectionKind {
  let sum = 0;
  for (const kind of SECTION_KINDS) if (r < (sum += mix[kind])) return kind;
  return 'drift';
}
