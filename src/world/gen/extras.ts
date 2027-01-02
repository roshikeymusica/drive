import { RACE } from '../../config/race';
import { hash } from '../../core/random';
import { baseFinishZ } from './course';
import type { Road } from './road';
import { depthIn, junctionNear } from './sites';
import { EDGE_LINE, LANE_WIDTH } from './width';

/**
 * 레이스 맵의 길 위에 놓이는 것: 충전 발판과 공사 구간. 자리는 시드와 길 모양만으로 정해진다.
 * 거리는 모두 z 로 재고, side 는 막힌 쪽(왼쪽이 1)이다.
 */
export interface Works { from: number; to: number; side: 1 | -1; lanes: 1 | 2 }
export interface Pad { z: number; d: number }
export interface Extras { works: readonly Works[]; pads: readonly Pad[] }

/** 공사 구간에서 막은 곳이 비스듬히 넓어지고 좁아지는 길이 */
export const TAPER = { into: 50, out: 20 } as const;
/** 공사를 알리는 표지판과 라바콘이 시작되는 곳 */
export const WARN = 200;
const CALM = 1 / 300; // 공사 구간과 그 앞뒤의 길은 이보다 덜 굽어야 한다
const BEND = [1 / 900, 1 / 240] as const; // 발판을 놓는 커브. 더 급한 커브의 바깥쪽은 잃는 시간이 발판 값보다 훨씬 커서 아무도 노리지 않는다

const none: Extras = { works: [], pads: [] };
const found = new WeakMap<Road, Extras>();

export function extrasOf(road: Road): Extras {
  if (!road.walled) return none;
  let e = found.get(road);
  if (!e) {
    const { finish } = road;
    const all = place(road, finish);
    // 결승선을 옮긴 코스는 그 앞에 있는 것만 쓴다
    e = finish === null ? all : { works: all.works.filter((w) => w.from < finish), pads: all.pads.filter((p) => p.z < finish) };
    found.set(road, e);
  }
  return e;
}

/**
 * 기본 코스의 것을 먼저 놓고, until 이 그보다 멀면 거기까지 같은 간격으로 이어서 놓는다.
 * 기본 코스의 자리도, 이어진 곳의 자리도 until 이나 결승선과 무관하다.
 */
export function place(road: Road, until: number | null = null): Extras {
  const finish = baseFinishZ(road);
  const bends = new Map<number, number>();
  /** 길의 곡률. z 는 5 의 배수 */
  const bend = (z: number) => {
    let k = bends.get(z);
    if (k === undefined) bends.set(z, (k = road.nearest(road.xAt(z), z, 5)!.curvature));
    return k;
  };
  /** 구조물과 뜨는 언덕에서 이만큼 떨어져 있는지 */
  const open = (z: number, site: number, hop: number) => {
    const j = junctionNear(road.seed, z);
    return !(j && depthIn(j, z) > -site) && !road.segment(road.indexAt(z)).hops.some((top) => Math.abs(top - z) < hop);
  };
  const choose = <T>(list: readonly T[], i: number, salt: number): T | undefined => list[Math.floor(hash(road.seed, i, 0, salt) * list.length)];

  // ---- 공사 구간: 기본 코스의 앞쪽 절반과 뒤쪽 절반, 그 뒤로는 그만한 길이마다 하나씩. 알맞은 자리가 없으면 두지 않는다
  const works: Works[] = [];
  const first = RACE.start + RACE.works.start;
  const last = finish - RACE.works.finish;
  const half = (last - first) / 2;
  const worksFrom = (i: number) => (i < RACE.works.count ? first + half * i : finish + WARN + half * (i - RACE.works.count));
  // 발판이 공사 구간을 피해야 하므로 공사 구간을 조금 더 멀리까지 정해 둔다
  for (let i = 0; i < RACE.works.count || (until !== null && worksFrom(i) < until + RACE.pad.every * 2); i++) {
    const block = worksFrom(i);
    const length = 110 + 5 * Math.floor(hash(road.seed, i, 1, 26) * 13);
    const fits: number[] = [];
    for (let from = Math.ceil(block / 20) * 20; from + length < block + half - 150; from += 20) {
      let ok = true;
      for (let z = from - WARN; ok && z <= from + length + 100; z += 10) ok = Math.abs(bend(z)) < CALM && open(z, 30, 130);
      if (ok) fits.push(from);
    }
    const from = choose(fits, i, 26);
    if (from === undefined) continue;
    works.push({ from, to: from + length, side: hash(road.seed, i, 2, 26) < 0.6 ? -1 : 1, lanes: hash(road.seed, i, 3, 26) < 0.5 ? 1 : 2 });
  }

  // ---- 충전 발판: 일정한 간격마다 커브 하나를 골라 가장 굽은 곳의 바깥쪽 차로에 놓는다
  const pads: Pad[] = [];
  const begin = RACE.start + RACE.pad.start;
  const end = finish - RACE.pad.finish;
  const slots = Math.max(1, Math.round((end - begin) / RACE.pad.every));
  const padsFrom = (i: number) => (i < slots ? begin : finish) + ((end - begin) * (i < slots ? i : i - slots)) / slots;
  for (let i = 0; i < slots || (until !== null && padsFrom(i) < until); i++) {
    const a = padsFrom(i);
    const b = (i < slots ? begin + ((end - begin) * (i + 1)) / slots : a + (end - begin) / slots) - 150;
    const fits: number[] = [];
    for (let z = Math.ceil(a / 10) * 10; z < b; z += 10) {
      const k = Math.abs(bend(z));
      if (k < BEND[0] || k > BEND[1] || !open(z, 25, 90)) continue;
      if (Math.abs(bend(z - 30)) > k || Math.abs(bend(z + 30)) > k) continue;
      if (works.some((w) => z > w.from - WARN && z < w.to + 60)) continue;
      fits.push(z);
    }
    const z = choose(fits, i, 27);
    if (z !== undefined) pads.push({ z, d: -Math.sign(bend(z)) * LANE_WIDTH * 2.5 });
  }
  return { works, pads };
}

/** 막은 곳의 안쪽 경계가 길 중심에서 얼마나 떨어져 있는지. wide 는 아직 막지 않은 곳의 값 */
function edgeOf(w: Works, z: number, wide: number): number {
  const shut = EDGE_LINE - LANE_WIDTH * w.lanes;
  const k = Math.min((z - w.from) / TAPER.into, (w.to - z) / TAPER.out, 1);
  return k <= 0 ? wide : wide + (shut - wide) * k;
}

/** 그 z 에서 공사로 막힌 쪽과 안쪽 경계, 그 경계가 비스듬한 정도(앞으로 1m 갈 때). 막히지 않았으면 null */
export function shutAt(road: Road, z: number, wide: number): { side: 1 | -1; edge: number; slope: number } | null {
  for (const w of extrasOf(road).works) {
    if (z <= w.from || z >= w.to) continue;
    const edge = edgeOf(w, z, wide);
    return { side: w.side, edge, slope: edgeOf(w, Math.min(z + 0.5, w.to - 1e-3), wide) * 2 - edge * 2 };
  }
  return null;
}
