import { RACE } from '../config/race';
import type { Tuning } from '../config/tuning';
import { DEG, lerp } from '../core/math';
import type { Track } from './track';

const STEP = 8; // 길을 재 두는 간격 (m)
const TICK = 0.25; // 앞일을 어림하는 간격 (초)
const BRAKE = 18;
/** 부스트가 끝난 뒤에도 빠른 만큼 더 가는 것까지 친다 (초) */
const AFTER = 4;
/** 바를 1m 덜 채우는 것을 몇 m 손해로 칠지 */
const WASTE = 0.08;
/** 기다리는 1초를 몇 m 손해로 칠지 */
const PATIENCE = 1;

/**
 * 발판을 지나는 선으로 달리면 그냥 달릴 때보다 몇 초를 잃는지 발판마다 어림한다.
 * slide 는 미끄러지며 돌 때, steady 는 발판을 노리느라 미끄러지지 않고 돌 때의 접지다.
 * 커브 바깥으로 돌아가는 거리와, 그 선의 커브에서 낼 수 있는 속도를 견준다.
 */
export function padCosts(track: Track, t: Tuning, slide: number, steady: number): number[] {
  const AROUND = 320;
  const seconds = (from: number, pads: boolean) => {
    const n = (AROUND * 2) / STEP;
    const at = Array.from({ length: n }, (_, i) => track.racingLine(from + i * STEP, pads));
    const limit = at.map(({ bend }) => Math.sqrt((pads ? steady : slide) / Math.max(Math.abs(bend), 1e-4)));
    for (let i = n - 2; i >= 0; i--) limit[i] = Math.min(limit[i]!, Math.sqrt(limit[i + 1]! ** 2 + 2 * BRAKE * STEP));
    let v = Math.min(limit[0]!, t.topSpeed * 0.9);
    return at.reduce((time, { side }, i) => {
      const long = STEP * (1 - track.curvature(from + i * STEP) * side);
      v = Math.min(limit[i]!, v + (t.enginePower * Math.max(0, 1 - (v / t.topSpeed) ** 1.6) * long) / v);
      return time + long / v;
    }, 0);
  };
  return track.course.pads.map(({ s }) => seconds(s - AROUND, true) - seconds(s - AROUND, false));
}

/**
 * 부스트를 언제 쓸지 정한다. 앞길을 어림으로 달려 보고, 지금 쓸 때와 조금 뒤에 쓸 때 더 가는 거리를 견준다.
 * 플레이어도 눈으로 볼 수 있는 길의 모양만 쓴다.
 */
export class BoostPlan {
  /** 그 자리를 지날 수 있는 속도. 앞 커브를 위해 미리 줄이는 것까지 넣었다 */
  private readonly limit: Float64Array;
  private readonly bend: Float64Array;

  constructor(track: Track, private readonly t: Tuning, grip: number, private readonly drift: number, racingLine: number) {
    const n = Math.ceil(track.course.length / STEP) + 1;
    this.bend = Float64Array.from({ length: n }, (_, i) => Math.abs(racingLine > 0 ? lerp(track.curvature(i * STEP), track.racingLine(i * STEP).bend, racingLine) : track.curvature(i * STEP)));
    this.limit = this.bend.map((k) => Math.sqrt(grip / Math.max(k, 1e-4)));
    for (let i = n - 2; i >= 0; i--) this.limit[i] = Math.min(this.limit[i]!, Math.sqrt(this.limit[i + 1]! ** 2 + 2 * BRAKE * STEP));
  }

  /** 지금 쓰는 것이 foresight 초 안에서 가장 나은지 */
  now(s: number, v: number, foresight: number): boolean {
    const end = foresight + RACE.boost.seconds + AFTER;
    const plain = this.run(s, v, Infinity, end);
    const worth = (wait: number) => {
      const r = this.run(s, v, wait, end);
      // 먼저 쓸수록 다시 채울 시간이 길다
      return r.far - plain.far - r.lost * WASTE - wait * PATIENCE;
    };
    const first = worth(0);
    for (let w = 0.5; w <= foresight; w += 0.5) if (worth(w) > first) return false;
    return true;
  }

  /** at 초 뒤에 부스트를 켜고 달렸을 때 간 거리와, 그동안 바를 채우지 못한 드리프트 거리 */
  private run(s: number, v: number, at: number, end: number): { far: number; lost: number } {
    const { t, limit, bend } = this;
    const B = RACE.boost;
    const from = s;
    let lost = 0;
    for (let time = 0; time < end; time += TICK) {
      const i = Math.floor(Math.max(0, s) / STEP);
      if (i >= limit.length) break;
      const on = time >= at && time < at + B.seconds;
      const top = t.topSpeed * (on ? B.topSpeed : 1);
      const side = bend[i]! * v * v;
      const sliding = side > this.drift;
      const drag = sliding ? t.driftDrag * Math.min(1, side / t.driftTurn) * Math.sin(t.driftAngle * DEG) : 0;
      v = Math.min(limit[i]!, v + (t.enginePower * (on ? B.power : 1) * (1 - (v / top) ** 1.6) - drag) * TICK);
      s += v * TICK;
      if (sliding && time < at + B.seconds) lost += v * TICK;
    }
    return { far: s - from, lost };
  }
}
