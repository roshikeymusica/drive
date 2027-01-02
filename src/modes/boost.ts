import { RACE } from '../config/race';
import { DEG } from '../core/math';
import type { CarState } from '../vehicle/physics';

const B = RACE.boost;

/** 지금 바를 채우는 드리프트인지 */
function earning(c: CarState): boolean {
  return c.drifting && Math.abs(c.slip) >= B.minSlip * DEG
    && Math.hypot(c.vx, c.vz) >= B.minSpeed
    && c.paved && c.grounded && c.scrape === 0;
}

/**
 * Drift Boost 의 바. 플레이어와 AI 가 같은 규칙으로 쓴다.
 * 남은 시간은 차(CarState.boost)에 있고 물리가 줄여 나간다. 여기서는 채우고 켜기만 한다.
 */
export class DriftBoost {
  /** 모은 정도 0..1 */
  charge = 0;
  private held = false;

  reset(): void {
    this.charge = 0;
    this.held = false;
  }

  /** press 는 지금 부스트 키를 누르고 있는지. 누른 채로 가득 차도 저절로 켜지지 않는다 */
  step(dt: number, car: CarState, press: boolean): void {
    const fresh = press && !this.held;
    this.held = press;
    if (car.boost > 0) return;
    if (fresh && this.charge >= 1) {
      this.charge = 0;
      car.boost = B.seconds;
      return;
    }
    if (earning(car)) this.charge = Math.min(1, this.charge + (Math.hypot(car.vx, car.vz) * dt) / B.distance);
  }

  /** 충전 발판을 밟았다. 쓰는 중이거나 가득 찼으면 받지 않고 false */
  refill(car: CarState): boolean {
    if (car.boost > 0 || this.charge >= 1) return false;
    this.charge = Math.min(1, this.charge + RACE.pad.charge);
    return true;
  }

  /** 바에 보이는 정도 0..1 */
  level(car: CarState): number {
    return car.boost > 0 ? car.boost / B.seconds : this.charge;
  }
}
