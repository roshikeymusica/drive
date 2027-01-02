import { RACE } from '../../config/race';
import { clamp, lerp } from '../../core/math';
import type { Road } from './road';
import { SEGMENT } from './segments';
import { extrasOf, shutAt } from './extras';
import { EDGE_LINE, LANE_WIDTH } from './width';

const found = new WeakMap<Road, number>();

/** 결승선의 z. 정해진 범위에서 앞뒤 60m 가 가장 곧은 곳 */
export function finishZ(road: Road): number {
  let best = found.get(road);
  if (best !== undefined) return best;
  const gate = road.border(RACE.finish.gate);
  best = gate - RACE.finish.from;
  let least = Infinity;
  for (let z = best; z <= gate - RACE.finish.to; z += 5) {
    let bend = 0;
    for (let a = -60; a <= 60; a += 6) bend = Math.max(bend, Math.abs(road.nearest(road.xAt(z + a), z + a, 5)!.curvature));
    if (bend < least - 1e-9) {
      least = bend;
      best = z;
    }
  }
  found.set(road, best);
  return best;
}

export interface Pose { x: number; z: number; heading: number }

/** 길을 따라 잰 거리. 출발선이 0이고, 순위와 남은 거리는 모두 이것으로 계산한다. */
export class Course {
  /** 출발선에서 결승선까지 */
  readonly length: number;
  private readonly sums = new Map<number, Float64Array>();
  /** 구간 k 가 시작하는 곳까지의 거리 (구간 0 의 시작이 0) */
  private readonly starts = new Map<number, number>([[0, 0]]);
  private readonly zero: number;

  /** 충전 발판의 자리. s 는 출발선에서 잰 거리, d 는 길 중심에서 왼쪽으로 */
  readonly pads: readonly { s: number; d: number }[];

  constructor(readonly road: Road) {
    this.zero = this.raw(road.xAt(RACE.start), RACE.start);
    const z = finishZ(road);
    this.length = this.raw(road.xAt(z), z) - this.zero;
    this.pads = extrasOf(road).pads.map((p) => ({ s: this.raw(road.xAt(p.z), p.z) - this.zero, d: p.d }));
  }

  /** 구간 안에서 점마다의 누적 거리 */
  private sum(k: number): Float64Array {
    let s = this.sums.get(k);
    if (!s) {
      const r = this.road.segment(k);
      s = new Float64Array(r.count);
      for (let i = 1; i < r.count; i++) s[i] = s[i - 1]! + Math.hypot(r.x[i]! - r.x[i - 1]!, r.z[i]! - r.z[i - 1]!);
      this.sums.set(k, s);
    }
    return s;
  }

  private from(k: number): number {
    let at = this.starts.get(k);
    if (at === undefined) {
      const near = k > 0 ? k - 1 : k + 1;
      const s = this.sum(Math.min(k, near));
      at = this.from(near) + (k > 0 ? 1 : -1) * s[s.length - 1]!;
      this.starts.set(k, at);
    }
    return at;
  }

  private raw(x: number, z: number): number {
    // 길에서 아주 멀면 같은 z 의 길 위로 친다
    const hit = this.road.nearest(x, z, 80) ?? this.road.nearest(this.road.xAt(z), z, 5)!;
    const { segment: r, piece: i } = hit;
    return this.from(r.index) + this.sum(r.index)[i]! + Math.hypot(hit.x - r.x[i]!, hit.z - r.z[i]!);
  }

  /** 그 자리에서 가장 가까운 길 위의 점까지의 거리 */
  at(x: number, z: number): number {
    return this.raw(x, z) - this.zero;
  }

  /** 길을 따라 s 만큼 간 곳에서 왼쪽으로 d 떨어진 자리. 앞은 결승선 쪽 */
  spot(s: number, d: number): Pose {
    const at = s + this.zero;
    let k = Math.floor(at / SEGMENT);
    while (this.from(k) > at) k--;
    while (this.from(k + 1) <= at) k++;
    const sum = this.sum(k);
    const r = this.road.segment(k);
    const u = at - this.from(k);
    let lo = 0;
    let hi = r.count - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (sum[mid]! <= u) lo = mid;
      else hi = mid - 1;
    }
    const t = clamp((u - sum[lo]!) / (sum[lo + 1]! - sum[lo]!), 0, 1);
    const heading = lerp(r.heading[lo]!, r.heading[lo + 1]!, t);
    return {
      x: lerp(r.x[lo]!, r.x[lo + 1]!, t) + Math.cos(heading) * d,
      z: lerp(r.z[lo]!, r.z[lo + 1]!, t) - Math.sin(heading) * d,
      heading,
    };
  }

  /** s 에 공사로 막힌 곳이 없는 차로만 남긴다. 바로 앞에서 막히기 시작하는 차로도 뺀다 */
  freeLanes(s: number, lanes: readonly number[]): number[] {
    return lanes.filter((d) => [0, 20, 40, 60].every((a) => {
      const shut = shutAt(this.road, this.spot(s + a, 0).z, EDGE_LINE);
      return !shut || d * shut.side < shut.edge - 1.5;
    }));
  }

  /** 출발 자리. 0 이 맨 앞줄 왼쪽이고, 오른쪽 세 차로에 줄을 맞춘다 */
  grid(i: number): Pose {
    const row = Math.floor(i / RACE.columns);
    return this.spot(-3 - row * RACE.gap, -LANE_WIDTH * ((i % RACE.columns) + 0.5));
  }
}
