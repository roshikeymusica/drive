import { clamp, lerp } from '../core/math';
import type { CarState } from '../vehicle/physics';
import type { Course } from '../world/gen/course';
import { shutAt } from '../world/gen/extras';
import { sharpCorners } from '../world/gen/road';
import type { Seen } from './driver';

const STEP = 4;
const BEFORE = 120; // 출발선 뒤로 미리 재 두는 거리
/** 결승선을 지나고도 더 달릴 수 있는 거리 */
const RUN_OFF = 2500;
/** 레이싱 라인을 재는 간격과, 길 중심에서 벗어날 수 있는 거리 (m) */
const LINE_STEP = 16;
const LINE_WIDTH = 9.5;
/** 공사 구간의 벽에서 차의 가운데까지 두는 거리 */
const WORKS_GAP = 1.7;

/** 달리는 선: LINE_STEP 마다 길 중심에서 왼쪽으로 떨어진 거리와 굽은 정도 */
interface Line { side: Float64Array; bend: Float64Array }

/** 한쪽으로 굽은 급커브 하나 */
export interface Corner { from: number; to: number }

const tracks = new WeakMap<Course, Track>();

/** 그 코스의 Track. 긴 코스는 재는 데 오래 걸려서 한 번 잰 것을 계속 쓴다 */
export function trackOf(course: Course): Track {
  let track = tracks.get(course);
  if (!track) tracks.set(course, (track = new Track(course)));
  return track;
}

/** 길의 굽은 정도를 미리 재 둔 것. AI 12대가 계산할 때마다 길을 다시 뒤지지 않게 한다 */
export class Track {
  readonly corners: readonly Corner[];
  private readonly bend: Float64Array;
  /** 공사로 막히지 않은 폭. 차의 가운데가 이 안에 있어야 한다 */
  private readonly left: Float64Array;
  private readonly right: Float64Array;
  private racing: Line | null = null;
  private padded: Line | null = null;

  constructor(readonly course: Course) {
    const n = Math.ceil((BEFORE + course.length + RUN_OFF) / STEP) + 2;
    this.bend = new Float64Array(n);
    this.left = new Float64Array(n).fill(LINE_WIDTH);
    this.right = new Float64Array(n).fill(-LINE_WIDTH);
    for (let i = 0; i < n; i++) {
      const p = course.spot(i * STEP - BEFORE, 0);
      this.bend[i] = course.road.nearest(p.x, p.z, 5)!.curvature;
      const shut = shutAt(course.road, p.z, LINE_WIDTH + WORKS_GAP);
      if (shut) (shut.side > 0 ? this.left : this.right)[i] = shut.side * (shut.edge - WORKS_GAP);
    }
    this.corners = sharpCorners(this.bend).map(({ from, to }) => ({ from: from * STEP - BEFORE, to: to * STEP - BEFORE }));
  }

  /** 거리 s 에서 길 중심의 곡률. 왼쪽으로 굽으면 + */
  curvature(s: number): number {
    const u = Math.min(Math.max((s + BEFORE) / STEP, 0), this.bend.length - 1.001);
    const i = Math.floor(u);
    return lerp(this.bend[i]!, this.bend[i + 1]!, u - i);
  }

  /**
   * 커브를 바깥-안-바깥으로 도는 레이싱 라인. side 는 길 중심에서 왼쪽으로 떨어진 거리, bend 는 그 선을 따라갈 때의 곡률.
   * 길 폭 안에서 선이 가장 덜 굽게 조금씩 당겨 편다. 모든 AI 가 같이 쓰므로 한 번만 잰다.
   * pads 면 충전 발판을 모두 밟고 지나가는 선이다.
   */
  racingLine(s: number, pads = false): { side: number; bend: number } {
    const { side, bend } = pads ? (this.padded ??= this.measureLine(true)) : (this.racing ??= this.measureLine(false));
    const u = Math.min(Math.max((s + BEFORE) / LINE_STEP, 0), side.length - 1.001);
    const i = Math.floor(u);
    return { side: lerp(side[i]!, side[i + 1]!, u - i), bend: lerp(bend[i]!, bend[i + 1]!, u - i) };
  }

  /** s 에서 달릴 수 있는 폭 안으로 당긴 자리. ahead 만큼 앞까지 본다 */
  inside(s: number, d: number, ahead = 0): number {
    for (let a = 0; a <= ahead; a += STEP * 2) {
      const i = clamp(Math.round((s + a + BEFORE) / STEP), 0, this.bend.length - 1);
      d = clamp(d, this.right[i]!, this.left[i]!);
    }
    return d;
  }

  private measureLine(pads: boolean): Line {
    const n = Math.floor(((this.bend.length - 1) * STEP) / LINE_STEP);
    const road = Float64Array.from({ length: n }, (_, i) => this.curvature(i * LINE_STEP - BEFORE));
    const side = new Float64Array(n);
    const h2 = LINE_STEP ** 2;
    const at = (i: number) => road[i]! + (side[i - 1]! - 2 * side[i]! + side[i + 1]!) / h2;
    // 공사 구간에서는 막히지 않은 폭만 쓴다
    const pick = (from: Float64Array, i: number) => from[Math.min(Math.round((i * LINE_STEP) / STEP), from.length - 1)]!;
    const lo = side.map((_, i) => Math.max(pick(this.right, i - (i > 0 ? 1 : 0)), pick(this.right, i), pick(this.right, i + 1)));
    const hi = side.map((_, i) => Math.min(pick(this.left, i - (i > 0 ? 1 : 0)), pick(this.left, i), pick(this.left, i + 1)));
    if (pads) for (const p of this.course.pads) {
      for (const i of [Math.floor((p.s + BEFORE) / LINE_STEP), Math.ceil((p.s + BEFORE) / LINE_STEP)]) {
        lo[i] = p.d - 0.8;
        hi[i] = p.d + 0.8;
      }
    }
    for (let round = 0; round < 1500; round++) {
      for (let i = 2; i < n - 2; i++) {
        side[i] = clamp(side[i]! - (1.5 * h2 * (at(i - 1) - 2 * at(i) + at(i + 1))) / 6, lo[i]!, hi[i]!);
      }
    }
    return { side, bend: road.map((k, i) => (i > 0 && i < n - 1 ? at(i) / (1 - k * side[i]!) : k)) };
  }

  /** 길 중심에서 왼쪽으로 떨어진 거리 */
  aside(s: number, x: number, z: number): number {
    const p = this.course.spot(s, 0);
    return (x - p.x) * Math.cos(p.heading) - (z - p.z) * Math.sin(p.heading);
  }

  /** 거리 s 에 있는 차가 다른 운전사에게 어떻게 보이는지 */
  see(s: number, c: CarState, out: Seen = { s: 0, d: 0, v: 0 }): Seen {
    const p = this.course.spot(s, 0);
    out.s = s;
    out.d = (c.x - p.x) * Math.cos(p.heading) - (c.z - p.z) * Math.sin(p.heading);
    out.v = c.vx * Math.sin(p.heading) + c.vz * Math.cos(p.heading);
    return out;
  }

  /** s 에서 아직 끝나지 않은 첫 급커브의 번호. from 은 지난번 번호라 처음부터 다시 찾지 않는다 */
  cornerAfter(s: number, from: number): number {
    let i = Math.max(0, from);
    while (i > 0 && this.corners[i - 1]!.to > s) i--;
    while (i < this.corners.length && this.corners[i]!.to <= s) i++;
    return i;
  }
}
