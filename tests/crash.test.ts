import { describe, expect, it } from 'vitest';
import { defaultTuning } from '../src/config/tuning';
import { seedFromText } from '../src/core/random';
import { HALF_LENGTH, HALF_WIDTH, crash, keepInside } from '../src/vehicle/crash';
import { boxPush } from '../src/vehicle/boxPush';
import { createCar, stepCar, type CarInput, type CarState } from '../src/vehicle/physics';
import { Course } from '../src/world/gen/course';
import { RAIL_D } from '../src/world/gen/width';
import { WorldGround } from '../src/world/worldGround';

const t = defaultTuning();
const DT = 1 / 120;
const ground = new WorldGround(seedFromText('bench'), true);
const course = new Course(ground.terrain.road);
const speed = (c: CarState) => Math.hypot(c.vx, c.vz);
const at = (s: number, d: number, v: number, turn = 0): CarState => {
  const p = course.spot(s, d);
  const heading = p.heading + turn;
  return { ...createCar(p.x, p.z, heading), y: ground.height(p.x, p.z), vx: Math.sin(heading) * v, vz: Math.cos(heading) * v };
};
const gas: CarInput = { throttle: 1, brake: 0, steer: 0, handbrake: false };
const depth = (a: CarState, b: CarState) => boxPush(a, HALF_LENGTH, HALF_WIDTH, b.x, b.z, { rot: b.heading, halfX: HALF_WIDTH, halfZ: HALF_LENGTH })?.depth ?? 0;

function run(cars: CarState[], keys: CarInput[], seconds: number) {
  let out = 0;
  let fast = 0;
  let lift = 0;
  let flips = 0;
  let was = 0;
  for (let i = 0; i < seconds / DT; i++) {
    cars.forEach((c, k) => stepCar(c, keys[k]!, t, DT, ground));
    for (let a = 0; a < cars.length; a++) for (let b = a + 1; b < cars.length; b++) crash(cars[a]!, cars[b]!);
    for (const c of cars) {
      keepInside(c, ground);
      out = Math.max(out, Math.abs(ground.terrain.road.nearest(c.x, c.z, 60)!.d));
      fast = Math.max(fast, speed(c));
      lift = Math.max(lift, c.y - ground.height(c.x, c.z, c.y));
    }
    const touching = cars.length > 1 && depth(cars[0]!, cars[1]!) > 0.05 ? 1 : 0;
    if (touching !== was) flips++;
    was = touching;
  }
  return { out, fast, lift, flips };
}

describe('차끼리 충돌', () => {
  it('떨어져 있거나 높이가 다르면 아무 일도 없다', () => {
    const a = at(50, 0, 30);
    expect(crash(a, at(50, 2, 30))).toBeNull();
    expect(crash(a, at(56, 0, 30))).toBeNull();
    expect(crash(a, { ...at(51, 0, 30), y: a.y + 3 })).toBeNull();
    expect(a).toEqual(at(50, 0, 30));
  });

  it('누구를 먼저 계산해도 같고, 둘의 속도를 더한 값이 그대로다', () => {
    const pair = () => [at(50, 0, 60), at(53.5, 0.8, 30, 0.3)] as const;
    const [a, b] = pair();
    const [c, d] = pair();
    const sum = [a.vx + b.vx, a.vz + b.vz];
    expect(crash(a, b)).toBeGreaterThan(10);
    crash(d, c);
    for (const key of ['x', 'z', 'vx', 'vz', 'yawRate'] as const) {
      expect(a[key]).toBeCloseTo(c[key], 9);
      expect(b[key]).toBeCloseTo(d[key], 9);
    }
    expect(a.vx + b.vx).toBeCloseTo(sum[0]!, 9);
    expect(a.vz + b.vz).toBeCloseTo(sum[1]!, 9);
  });

  it.each([
    ['뒤에서 최고 속도로 박기', [50, 0, 75, 0], [80, 0.3, 0, 0]],
    ['마주 보고 박기', [50, 0, 75, 0], [110, 0.5, 75, Math.PI]],
    ['옆구리 박기', [50, -3, 50, 0.2], [60, 5, 30, -1.4]],
    ['나란히 비비기', [50, 0, 60, 0.05], [50, 2, 60, -0.05]],
    ['완전히 겹친 채 시작', [50, 0, 20, 0], [50, 0.1, 20, 0]],
    ['가드레일로 밀어붙이기', [50, 8, 60, 0.3], [50, 11, 60, 0]],
  ] as const)('%s: 튀어 오르거나 빨라지거나 레일을 넘지 않고 떨어진다', (_, p, q) => {
    const cars = [at(...(p as [number, number, number, number])), at(...(q as [number, number, number, number]))];
    const keys = [gas, { ...gas, throttle: 0.5 }];
    // 혼자 달렸을 때보다 빨라지면 충돌이 힘을 만들어 낸 것이다
    const alone = Math.max(...cars.map((c, i) => run([{ ...c }], [keys[i]!], 2.5).fast));
    const r = run(cars, keys, 2.5);
    expect(r.out).toBeLessThan(RAIL_D - 0.3);
    expect(r.fast).toBeLessThan(alone + 1);
    expect(r.lift).toBeLessThan(0.5);
    expect(r.flips).toBeLessThan(8); // 겹쳤다 떨어졌다 떨지 않는다
    expect(depth(cars[0]!, cars[1]!)).toBeLessThan(0.25);
  });
});
