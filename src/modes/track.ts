import { clamp, lerp } from '../core/math';
import type { CarState } from '../vehicle/physics';
import type { Course } from '../world/gen/course';
import type { Seen } from './driver';

const STEP = 4;
const BEFORE = 120; // 출발선 뒤로 미리 재 두는 거리
/** 결승선을 지나고도 더 달릴 수 있는 거리 */
const RUN_OFF = 2500;
/** 이보다 급하게 굽은 곳이 있으면 급커브로 친다 (1/반지름 m) */
const SHARP = 1 / 260;
/** 급커브의 들머리와 끝으로 치는 곳 */
const EDGE = 1 / 420;

/** 레이싱 라인을 재는 간격과, 길 중심에서 벗어날 수 있는 거리 (m) */
const LINE_STEP = 16;
const LINE_WIDTH = 9.5;

/** 한쪽으로 굽은 급커브 하나 */
export interface Corner { from: number; to: number }

/** 길의 굽은 정도를 미리 재 둔 것. AI 12대가 계산할 때마다 길을 다시 뒤지지 않게 한다 */
export class Track {
  readonly corners: readonly Corner[];
  private readonly bend: Float64Array;
  private racing: { side: Float64Array; bend: Float64Array } | null = null;

  constructor(readonly course: Course) {
    const n = Math.ceil((BEFORE + course.length + RUN_OFF) / STEP) + 2;
    this.bend = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const p = course.spot(i * STEP - BEFORE, 0);
      this.bend[i] = course.road.nearest(p.x, p.z, 5)!.curvature;
    }
    const corners: Corner[] = [];
    for (let i = 0; i < n; i++) {
      const side = Math.sign(this.bend[i]!);
      if (Math.abs(this.bend[i]!) < EDGE) continue;
      const from = i;
      let most = 0;
      while (i < n && this.bend[i]! * side >= EDGE) most = Math.max(most, Math.abs(this.bend[i++]!));
      if (most >= SHARP) corners.push({ from: from * STEP - BEFORE, to: i * STEP - BEFORE });
      i--;
    }
    this.corners = corners;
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
   */
  racingLine(s: number): { side: number; bend: number } {
    const { side, bend } = (this.racing ??= this.measureLine());
    const u = Math.min(Math.max((s + BEFORE) / LINE_STEP, 0), side.length - 1.001);
    const i = Math.floor(u);
    return { side: lerp(side[i]!, side[i + 1]!, u - i), bend: lerp(bend[i]!, bend[i + 1]!, u - i) };
  }

  private measureLine(): { side: Float64Array; bend: Float64Array } {
    const n = Math.floor(((this.bend.length - 1) * STEP) / LINE_STEP);
    const road = Float64Array.from({ length: n }, (_, i) => this.curvature(i * LINE_STEP - BEFORE));
    const side = new Float64Array(n);
    const h2 = LINE_STEP ** 2;
    const at = (i: number) => road[i]! + (side[i - 1]! - 2 * side[i]! + side[i + 1]!) / h2;
    for (let round = 0; round < 1500; round++) {
      for (let i = 2; i < n - 2; i++) {
        side[i] = clamp(side[i]! - (1.5 * h2 * (at(i - 1) - 2 * at(i) + at(i + 1))) / 6, -LINE_WIDTH, LINE_WIDTH);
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
