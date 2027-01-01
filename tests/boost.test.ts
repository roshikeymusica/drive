import { describe, expect, it } from 'vitest';
import { RACE } from '../src/config/race';
import { defaultTuning } from '../src/config/tuning';
import { DEG } from '../src/core/math';
import { seedFromText } from '../src/core/random';
import { DriftBoost } from '../src/modes/boost';
import { Free } from '../src/modes/free';
import { Race } from '../src/modes/race';
import { createCar, stepCar, type CarInput, type CarState } from '../src/vehicle/physics';
import { Course } from '../src/world/gen/course';
import { Terrain } from '../src/world/gen/terrain';

const t = defaultTuning();
const B = RACE.boost;
const DT = 1 / 120;
const idle: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const speed = (c: CarState) => Math.hypot(c.vx, c.vz);
/** 초속 20m 로 제대로 드리프트하는 차 */
const sliding = (change: Partial<CarState> = {}): CarState =>
  Object.assign(createCar(), { vz: 20, forwardSpeed: 18, drifting: true, slip: 30 * DEG }, change);
const fill = (b: DriftBoost, c: CarState, seconds: number, press = false) => {
  for (let i = 0; i < Math.round(seconds / DT); i++) b.step(DT, c, press);
};

describe('바 채우기', () => {
  it('드리프트한 거리만큼 차고 100% 를 넘지 않는다', () => {
    const b = new DriftBoost();
    fill(b, sliding(), 7);
    expect(b.charge).toBeCloseTo(140 / B.distance, 5);
    fill(b, sliding({ slip: -30 * DEG }), 7); // 반대쪽 드리프트도
    expect(b.charge).toBeCloseTo(280 / B.distance, 5);
    fill(b, sliding(), 60);
    expect(b.charge).toBe(1);
  });

  it('조건이 하나라도 빠지면 차지 않는다', () => {
    const cases: [string, Partial<CarState>][] = [
      ['드리프트 아님', { drifting: false }],
      ['미끄럼 각도 부족', { slip: 9.9 * DEG }],
      ['너무 느림', { vz: 59 / 3.6 }],
      ['길 밖', { paved: false }],
      ['공중', { grounded: false }],
      ['가드레일 긁는 중', { scrape: 0.1 }],
    ];
    for (const [name, change] of cases) {
      const b = new DriftBoost();
      fill(b, sliding(change), 2);
      expect(b.charge, name).toBe(0);
    }
    const b = new DriftBoost();
    fill(b, sliding({ slip: 10.1 * DEG, vz: 61 / 3.6 }), 2);
    expect(b.charge).toBeGreaterThan(0);
  });

  it('실제 물리로 드리프트해도 찬다', () => {
    const b = new DriftBoost();
    const c = Object.assign(createCar(), { vz: 40, forwardSpeed: 40 });
    for (let i = 0; i < 360; i++) {
      stepCar(c, { throttle: 1, brake: 0, steer: 1, handbrake: i < 40 }, t, DT);
      b.step(DT, c, false);
    }
    expect(b.charge).toBeGreaterThan(40 / B.distance);
  });
});

describe('부스트 쓰기', () => {
  const ready = () => {
    const b = new DriftBoost();
    b.charge = 1;
    return b;
  };

  it('가득 차지 않으면 아무 일도 없고, 누른 채로 가득 차도 저절로 켜지지 않는다', () => {
    const b = new DriftBoost();
    const c = sliding();
    fill(b, c, 60, true);
    expect(b.charge).toBe(1);
    expect(c.boost).toBe(0);
    b.step(DT, c, false);
    b.step(DT, c, true);
    expect(c.boost).toBe(B.seconds);
  });

  it('4초 뒤 끝나고, 그동안 바가 일정하게 줄고, 드리프트해도 차지 않는다', () => {
    const b = ready();
    const c = Object.assign(createCar(), { vz: 40, forwardSpeed: 40 });
    b.step(DT, c, true);
    let last = b.level(c);
    expect(last).toBe(1);
    let steps = 0;
    while (c.boost > 0) {
      // 중간부터는 가속에서 발을 떼고, 키를 다시 눌러 본다
      stepCar(c, { throttle: steps < 200 ? 1 : 0, brake: 0, steer: 1, handbrake: true }, t, DT);
      b.step(DT, c, steps % 20 < 10);
      if (c.boost > 0) {
        expect(last - b.level(c)).toBeCloseTo(DT / B.seconds, 6);
        expect(b.charge).toBe(0);
      }
      last = b.level(c);
      steps++;
    }
    expect(Math.abs(steps * DT - B.seconds)).toBeLessThan(0.02);
    expect(c.drifting).toBe(true);
  });

  it('더 세게 가속하고 한계 속도가 1.12배가 되며, 끝나면 서서히 돌아온다', () => {
    const go = (boost: number, seconds: number, v: number) => {
      const c = Object.assign(createCar(), { vz: v, forwardSpeed: v, boost });
      for (let i = 0; i < seconds / DT; i++) stepCar(c, { ...idle, throttle: 1 }, t, DT);
      return c;
    };
    expect(speed(go(4, 0.1, 0.01)) / speed(go(0, 0.1, 0.01))).toBeCloseTo(2, 1);
    const top = go(999, 60, 70);
    expect(speed(top)).toBeLessThanOrEqual(t.topSpeed * B.topSpeed);
    expect(speed(top)).toBeGreaterThan(t.topSpeed * B.topSpeed * 0.98);
    top.boost = 0;
    const before = speed(top);
    stepCar(top, { ...idle, throttle: 1 }, t, DT);
    expect(before - speed(top)).toBeLessThan(0.05);
    for (let i = 0; i < 30 / DT; i++) stepCar(top, { ...idle, throttle: 1 }, t, DT);
    expect(speed(top)).toBeLessThan(t.topSpeed * 1.01);
  });

  it('같은 속도에서 핸들 감각은 달라지지 않는다', () => {
    const turn = (boost: number) => {
      const c = Object.assign(createCar(), { vz: 50, forwardSpeed: 50, boost });
      for (let i = 0; i < 60; i++) stepCar(c, { ...idle, steer: 1 }, t, DT);
      return [c.x, c.z, c.heading];
    };
    expect(turn(4)).toEqual(turn(0));
  });
});

describe('모드', () => {
  const race = () => {
    const r = new Race(new Course(new Terrain(seedFromText('drive'), true).road));
    const c = createCar(r.slot.x, r.slot.z, r.slot.heading);
    r.begin(c);
    return { r, c };
  };
  const press = { ...idle, throttle: 1, boost: true };

  it('0% 로 시작하고, 카운트다운과 시동이 꺼진 동안에는 켜지지 않는다', () => {
    const { r, c } = race();
    expect(r.me.boost.level(c)).toBe(0);
    expect(r.control(press, c).boost).toBeFalsy();
    while (r.phase === 'countdown') r.step(DT, c, r.control(press, c));
    r.me.boost.charge = 1;
    r.me.respawn();
    r.step(DT, c, r.control(press, c));
    expect(c.boost).toBe(0);
    while (r.me.stall > 0) r.step(DT, c, r.control(idle, c));
    r.step(DT, c, r.control(press, c));
    expect(c.boost).toBe(B.seconds);
    r.begin(c);
    expect(r.me.boost.charge).toBe(0);
  });

  it('Free 에서는 눌러도 동작하지 않는다', () => {
    // 바를 채우고 켜는 규칙은 레이스의 step 에만 있다
    expect('step' in Free.prototype).toBe(false);
    const drive = (boost: boolean) => {
      const c = createCar();
      for (let i = 0; i < 600; i++) stepCar(c, { throttle: 1, brake: 0, steer: i > 300 ? 1 : 0, handbrake: i > 320 && i < 360, boost }, t, DT);
      return c;
    };
    expect(drive(true)).toEqual(drive(false));
  });
});
