import { hash, noise1 } from '../../core/random';
import { finishZ } from './course';
import { bankOf, type RoadSegment } from './road';
import { depthIn } from './sites';
import type { Terrain } from './terrain';
import { RAIL_D } from './width';

/**
 * 길가에 서는 것들의 자리. 시드와 길의 조각 번호만으로 정해진다.
 * 화면과 충돌 계산이 같은 함수를 써서 보이는 것과 부딪히는 것이 늘 같다.
 *
 * 모두 가드레일이 서는 선이나 그 바깥에 있어, 무엇도 차가 달리는 곳을 막지 않는다.
 */
export const FIXTURES = ['marker', 'lamp', 'pole', 'sign_left', 'sign_right', 'sign_rock', 'chev_left', 'chev_right'] as const;
export type FixtureKind = (typeof FIXTURES)[number];
export interface Fixture {
  kind: FixtureKind;
  x: number;
  y: number;
  z: number;
  rot: number;
  /** 청크 안에서의 번호 (부서진 것을 기억할 때 쓴다) */
  code: number;
}

const SHARP = 1 / 260; // 이보다 급하게 굽으면 갈매기 표지를 세운다
const POLE_EVERY = 10;
/** 길 중심에서의 거리 */
const MARKER_D = RAIL_D;
const LAMP_D = RAIL_D + 0.4;
const SIGN_D = RAIL_D + 1.3;
export const POLE_D = RAIL_D + 3.1;
const SINK = 0.12; // 길 옆 땅은 포장보다 이만큼 낮다
/** 나무 칸 번호(0..1023) 다음부터 쓴다 */
const CODE = 1024;

/** 길 조각의 시작점에서 옆으로 d 만큼 간 자리 */
export function beside(r: RoadSegment, i: number, d: number): { x: number; y: number; z: number } {
  const h = r.heading[i]!;
  return { x: r.x[i]! + Math.cos(h) * d, y: r.y[i]! - bankOf(r.curvature[i]!) * d, z: r.z[i]! - Math.sin(h) * d };
}

/** 전봇대가 이어지는 구간, 가로등이 이어지는 구간, 아무것도 없는 구간이 번갈아 나온다 */
const stretch = (t: Terrain, z: number) => noise1(t.seed, z / 900, 81);

export interface Pole { x: number; y: number; z: number; segment: RoadSegment; piece: number }

/** 터널, 다리, 휴게소와 결승선 옆에는 길가 시설을 세우지 않는다 */
function reserved(t: Terrain, z: number, margin: number): boolean {
  if (t.walled && Math.abs(z - finishZ(t.road)) < margin) return true;
  const j = t.junction(z);
  return j !== null && depthIn(j, z) > -margin;
}

function poleAt(t: Terrain, segment: RoadSegment, piece: number): Pole | null {
  if (reserved(t, segment.z[piece]!, 14)) return null;
  if (stretch(t, segment.z[piece]!) > 0.52) return null;
  const p = beside(segment, piece, POLE_D);
  return { ...p, y: p.y - SINK, segment, piece };
}

/** 앞(+1)이나 뒤(-1)의 전봇대. 구간이 바뀌어도 이어진다 */
function neighbor(t: Terrain, r: RoadSegment, i: number, dir: 1 | -1): Pole | null {
  const j = i + dir * POLE_EVERY;
  if (j >= 0 && j < r.count - 1) return poleAt(t, r, j);
  const other = t.road.segment(r.index + dir);
  const first = POLE_EVERY / 2;
  return poleAt(t, other, dir > 0 ? first : Math.floor((other.count - 2 - first) / POLE_EVERY) * POLE_EVERY + first);
}

/** 이 조각에 전봇대가 있으면 그것과 다음 전봇대 */
export function polePair(t: Terrain, r: RoadSegment, i: number): { from: Pole; to: Pole | null } | null {
  if (i % POLE_EVERY !== POLE_EVERY / 2 || i >= r.count - 1) return null;
  const from = poleAt(t, r, i);
  return from && { from, to: neighbor(t, r, i, 1) };
}

export function fixturesAt(t: Terrain, r: RoadSegment, i: number): Fixture[] {
  const out: Fixture[] = [];
  if (reserved(t, r.z[i]!, 9)) return out;
  const heading = r.heading[i]!;
  const add = (kind: FixtureKind, d: number, rot: number, slot: number) => {
    const p = beside(r, i, d);
    out.push({ kind, x: p.x, y: p.y - SINK, z: p.z, rot, code: CODE + i * 8 + slot });
  };
  const bend = (j: number) => (j >= 0 && j < r.count && Math.abs(r.curvature[j]!) > SHARP ? Math.sign(r.curvature[j]!) : 0);

  const pole = polePair(t, r, i);
  if (pole) {
    // 앞뒤 전봇대를 잇는 방향으로 서야 전깃줄이 바르게 걸린다
    const a = neighbor(t, r, i, -1) ?? pole.from;
    const b = pole.to ?? pole.from;
    add('pole', POLE_D, a === b ? heading : Math.atan2(b.x - a.x, b.z - a.z), 2);
  }

  const here = bend(i);
  const chevron = i % 5 === 0 && here !== 0;
  if (chevron) add(here > 0 ? 'chev_left' : 'chev_right', -here * SIGN_D, heading, 6); // 커브 바깥쪽
  if (i % 9 === 0 && !(chevron && here < 0)) {
    // 레이스에서는 그 자리에 가드레일이 서니 뒤로 물린다
    add('marker', MARKER_D + (t.walled ? 0.6 : 0), heading, 0);
  }
  if (i % 9 === 4 && stretch(t, r.z[i]!) > 0.6) add('lamp', LAMP_D, heading, 1);

  // 커브 예고: 급커브가 시작되기 50m 쯤 앞, 달리는 쪽에서 오른편
  const ahead = (dir: 1 | -1) => {
    for (let n = 1; n < 21; n++) {
      const b = bend(i + n * dir);
      if (b) return n >= 12 ? b : 0;
    }
    return 0;
  };
  if (!here && i % 9 === 2) {
    const b = ahead(1);
    if (b) add(b > 0 ? 'sign_left' : 'sign_right', -SIGN_D, heading, 3);
  }
  if (!here && i % 9 === 6) {
    const b = ahead(-1);
    if (b) add(b > 0 ? 'sign_right' : 'sign_left', SIGN_D, heading + Math.PI, 4);
  }
  // 낙석 주의: 길 바로 옆이 절벽인 곳에 드문드문
  if (i % 45 === 41 && !here && hash(t.seed, r.index, i, 82) < 0.6) {
    const c = beside(r, i, 44);
    if (t.natural(c.x, c.z) > r.y[i]! + 14) add('sign_rock', -SIGN_D, heading, 5);
  }
  return out;
}
