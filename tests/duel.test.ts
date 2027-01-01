import { describe, expect, it } from 'vitest';
import { defaultTuning } from '../src/config/tuning';
import { seedFromText } from '../src/core/random';
import { Field } from '../src/modes/field';
import { Race } from '../src/modes/race';
import { createCar, type CarState } from '../src/vehicle/physics';
import { Course } from '../src/world/gen/course';
import { LANE_WIDTH } from '../src/world/gen/width';
import { WorldGround } from '../src/world/worldGround';

const DT = 1 / 120;
const idle = { throttle: 0, brake: 0, steer: 0, handbrake: false };

function duel(name: string, level: 'easy' | 'normal' | 'hard' = 'normal') {
  const seed = seedFromText(name);
  const ground = new WorldGround(seed, true);
  const race = new Race(new Course(ground.terrain.road), true);
  const field = new Field(race, ground, defaultTuning(), seed, level, 1);
  const me: CarState = { ...createCar(race.slot.x, race.slot.z, race.slot.heading) };
  me.y = ground.height(me.x, me.z);
  race.begin(race.slot);
  const step = () => {
    race.step(DT, me, idle);
    field.step(DT, me);
    race.settle();
  };
  const move = (c: CarState, s: number, d: number, v: number) => {
    const p = race.course.spot(s, d);
    Object.assign(c, { x: p.x, z: p.z, heading: p.heading, y: ground.height(p.x, p.z), vx: Math.sin(p.heading) * v, vz: Math.cos(p.heading) * v });
  };
  return { race, field, me, step, move, rival: field.rivals[0]! };
}

describe('Duel', () => {
  it('둘이 맨 앞줄에 나란히 선다', () => {
    const { race, rival, me } = duel('노을');
    expect(race.racers).toHaveLength(2);
    expect(Math.abs(race.me.dist - rival.racer.dist)).toBeLessThan(0.5);
    expect(Math.hypot(me.x - rival.car.x, me.z - rival.car.z)).toBeCloseTo(LANE_WIDTH, 1);
  });

  it.each(['easy', 'normal', 'hard'] as const)('%s: 상대가 먼저 통과하면 그 순간 끝나고 상대가 이긴다', (level) => {
    const { race, step, rival } = duel('bench', level);
    for (let i = 0; i < 260 / DT && race.phase !== 'done'; i++) step();
    expect(race.winner).toBe(rival.racer);
    expect(race.time - rival.racer.finish!).toBeLessThan(DT + 1e-6);
    expect(race.me.finish).toBeNull();
    // 상대는 통과한 뒤에도 계속 달린다
    for (let i = 0; i < 5 / DT; i++) step();
    expect(rival.racer.dist).toBeGreaterThan(race.course.length + 100);
    expect(race.winner).toBe(rival.racer);
  }, 30000);

  it('같은 계산에서 둘 다 통과하면 기록이 빠른 쪽이 이긴다', () => {
    for (const mine of [true, false]) {
      const { race, step, rival, me, move } = duel('drive');
      while (race.phase !== 'racing') step();
      // 상대는 이번 계산(0.5m)의 40% 쯤에서 넘는다. 나는 그보다 빠르거나 늦게 넘긴다
      move(rival.car, race.course.length - 0.2, 5.25, 60);
      rival.racer.place(rival.car);
      move(me, race.course.length - 0.2, -5.25, 60);
      race.me.place(me);
      move(me, race.course.length + (mine ? 0.9 : 0.05), -5.25, 60);
      step();
      expect(race.me.finish).not.toBeNull();
      expect(rival.racer.finish).not.toBeNull();
      expect(race.winner).toBe(mine ? race.me : rival.racer);
    }
  });

  it('내가 이긴 뒤 상대가 들어와도 승자는 그대로이고, 포기하면 상대가 이긴다', () => {
    const a = duel('Z9');
    while (a.race.phase !== 'racing') a.step();
    a.move(a.me, a.race.course.length - 1, -5.25, 50);
    a.race.me.place(a.me);
    a.move(a.me, a.race.course.length + 1, -5.25, 50);
    a.step();
    expect(a.race.winner).toBe(a.race.me);
    a.move(a.rival.car, a.race.course.length - 5, 5.25, 50);
    a.rival.racer.place(a.rival.car);
    for (let i = 0; i < 1 / DT; i++) a.step();
    expect(a.rival.racer.finish).not.toBeNull();
    expect(a.race.winner).toBe(a.race.me);

    const b = duel('Z9');
    b.race.giveUp();
    expect(b.race.winner).toBe(b.rival.racer);
    b.race.begin(b.race.slot);
    expect(b.race.winner).toBeNull();
  });
});
