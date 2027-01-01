import { describe, expect, it } from 'vitest';
import { defaultTuning } from '../src/config/tuning';
import { FixedStep } from '../src/core/fixedStep';
import { DEG } from '../src/core/math';
import { createCar, stepCar, type CarInput, type CarState } from '../src/vehicle/physics';

const t = defaultTuning();
const DT = 1 / 120;
const idle: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const run = (c: CarState, seconds: number, input: Partial<CarInput>, each?: () => void) => {
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    stepCar(c, { ...idle, ...input }, t, DT);
    each?.();
  }
  return c;
};
const speed = (c: CarState) => Math.hypot(c.vx, c.vz);
const cruising = (v: number) => Object.assign(createCar(), { vz: v, forwardSpeed: v });

describe('운전 물리', () => {
  it('화면 주사율이 달라도 같은 결과가 나온다', () => {
    const drive = (fps: number) => {
      const c = createCar();
      const clock = new FixedStep();
      let tick = 0;
      while (tick < 1200) {
        clock.advance(1 / fps, (dt) => {
          if (tick++ >= 1200) return;
          stepCar(c, { throttle: 1, brake: 0, steer: tick > 400 ? 1 : 0, handbrake: tick > 500 && tick < 560 }, t, dt);
        });
      }
      return c;
    };
    const base = drive(60);
    expect(speed(base)).toBeGreaterThan(5);
    for (const fps of [30, 75, 144, 240]) expect(drive(fps)).toEqual(base);
  });

  it('곧게 가속하고 최고 속도를 넘지 않는다', () => {
    const c = run(createCar(), 4, { throttle: 1 });
    expect(speed(c) * 3.6).toBeGreaterThan(100);
    expect(Math.abs(c.x)).toBeLessThan(1e-6);
    run(c, 60, { throttle: 1 });
    expect(speed(c)).toBeLessThanOrEqual(t.topSpeed);
    expect(speed(c)).toBeGreaterThan(t.topSpeed * 0.95);
  });

  it('왼쪽 핸들은 화면에서 왼쪽(+X)으로 간다', () => {
    expect(run(cruising(20), 1, { throttle: 1, steer: 1 }).x).toBeGreaterThan(1);
    expect(run(cruising(20), 1, { throttle: 1, steer: -1 }).x).toBeLessThan(-1);
  });

  it('평소 코너에서는 거의 미끄러지지 않는다', () => {
    const c = run(cruising(40), 2, { throttle: 1, steer: 1 });
    expect(c.drifting).toBe(false);
    expect(Math.abs(c.slip)).toBeLessThan(8 * DEG);
  });

  it('Space 를 잠깐 눌러도 드리프트가 이어지고, 핸들을 놓으면 펴진다', () => {
    for (const v of [15, 30, 60]) {
      const c = run(cruising(v), 0.3, { throttle: 1, steer: 1 });
      run(c, 0.4, { throttle: 1, steer: 1, handbrake: true });
      let max = 0;
      run(c, 2.5, { throttle: 1, steer: 1 }, () => { max = Math.max(max, c.slip); });
      expect(c.drifting).toBe(true);
      expect(c.slip).toBeGreaterThan(25 * DEG);
      expect(max).toBeLessThan(65 * DEG); // 팽이처럼 돌지 않음
      expect(speed(c)).toBeGreaterThan(Math.min(v, 40) * 0.7);
      run(c, 1.8, { throttle: 1 });
      expect(c.drifting).toBe(false);
      expect(Math.abs(c.slip)).toBeLessThan(3 * DEG);
    }
  });

  it('반대로 꺾으면 반대쪽 드리프트로 넘어간다', () => {
    const c = run(cruising(30), 1, { throttle: 1, steer: 1, handbrake: true });
    run(c, 1.5, { throttle: 1, steer: -1 });
    expect(c.drifting).toBe(true);
    expect(c.slip).toBeLessThan(-20 * DEG);
  });

  it('브레이크로 멈춘 뒤 후진하고, 아무것도 안 누르면 멈춘다', () => {
    const c = run(cruising(30), 1.5, { brake: 1 });
    run(c, 3, { brake: 1 });
    expect(c.forwardSpeed).toBeLessThan(-5);
    expect(c.forwardSpeed).toBeGreaterThanOrEqual(-t.reverseSpeed);
    run(c, 20, {});
    expect(speed(c)).toBe(0);
  });
});
