import { approach, clamp } from '../core/math';

/** 소리용 가상 변속기. 실제 가속에는 영향을 주지 않는다. */
const TOPS = [0.17, 0.31, 0.48, 0.7, 1.02]; // 최고 속도 대비 단별 한계

export class Gearbox {
  gear = 0;
  /** 회전수 0(공회전)..1(한계) */
  rpm = 0;
  /** 변속하는 순간 힘이 빠지는 정도 0..1 */
  cut = 0;

  update(speed01: number, throttle: number, sliding: number, dt: number): void {
    const at = (g: number) => speed01 / TOPS[g]!;
    this.cut = Math.max(0, this.cut - dt / 0.16);
    if (this.cut === 0) {
      if (this.gear < TOPS.length - 1 && at(this.gear) > 0.97) {
        this.gear++;
        this.cut = 1;
      } else if (this.gear > 0 && at(this.gear - 1) < 0.72) {
        this.gear--;
        this.cut = 0.5;
      }
    }
    // 출발할 때와 미끄러질 때는 바퀴가 헛돌아 회전수가 더 오른다
    const slipUp = this.gear === 0 ? throttle * 0.3 * (1 - clamp(speed01 / 0.1, 0, 1)) : 0;
    const target = clamp(at(this.gear) * 0.95 + slipUp + sliding * throttle * 0.14, 0, 1);
    this.rpm = approach(this.rpm, target, (target > this.rpm ? 2.6 : 3.4) * dt);
  }
}
