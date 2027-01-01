/** 물리를 항상 같은 시간 간격으로 돌린다. 화면이 30fps든 144fps든 결과가 같다. */
export class FixedStep {
  private acc = 0;
  constructor(readonly dt = 1 / 120, private readonly maxFrame = 0.1) {}

  /** 지난 프레임 시간만큼 step 을 실행하고, 두 상태 사이 보간 비율(0..1)을 돌려준다. */
  advance(frameTime: number, step: (dt: number) => void): number {
    this.acc += Math.min(frameTime, this.maxFrame);
    while (this.acc >= this.dt) {
      step(this.dt);
      this.acc -= this.dt;
    }
    return this.acc / this.dt;
  }
}
