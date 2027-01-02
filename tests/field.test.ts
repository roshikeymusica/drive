import { describe, expect, it } from 'vitest';
import { AI, DRIVERS, type Level } from '../src/config/ai';
import { RACE } from '../src/config/race';
import { defaultTuning } from '../src/config/tuning';
import { seedFromText } from '../src/core/random';
import { Field } from '../src/modes/field';
import { Race } from '../src/modes/race';
import { createCar, type CarState } from '../src/vehicle/physics';
import { Course } from '../src/world/gen/course';
import { RAIL_D } from '../src/world/gen/width';
import { WorldGround } from '../src/world/worldGround';

const DT = 1 / 120;
const idle = { throttle: 0, brake: 0, steer: 0, handbrake: false };

/** 내 차는 그 자리에 세워 두고 AI 만 달리게 한다 */
function match(name: string, level: Level, parked?: [number, number]) {
  const seed = seedFromText(name);
  const ground = new WorldGround(seed, true);
  const race = new Race(new Course(ground.terrain.road));
  const field = new Field(race, ground, defaultTuning(), seed, level);
  const p = parked ? race.course.spot(...parked) : { x: 9999, z: -9999, heading: 0 };
  const me: CarState = { ...createCar(p.x, p.z, p.heading), y: parked ? ground.height(p.x, p.z) : -999 };
  race.begin(race.slot);
  const step = () => {
    if (parked) race.step(DT, me, idle);
    else if (race.phase === 'countdown') race.step(DT, { ...me, ...race.slot }, idle);
    else race.time += DT;
    return field.step(DT, me);
  };
  return { ground, race, field, me, step };
}

describe('AI 레이스', () => {
  it.each(['easy', 'normal', 'hard'] as const)('%s: 모두 도로 안에서 완주하고, 추월하고, 규칙대로 부스트를 쓴다', (level) => {
    for (const name of ['노을', 'Z9', 'm54', 'm76']) {
      const { ground, race, field, step } = match(name, level);
      const n = field.rivals.length;
      const drifted = Array<number>(n).fill(0);
      const used = Array<number>(n).fill(0);
      const was = Array<number>(n).fill(0);
      const standing = Array<number>(n).fill(0);
      let order: number[] = [];
      let passes = 0;
      let idleFull = 0;
      let i = 0;
      for (; i < 300 / DT && field.rivals.some((r) => r.racer.finish === null); i++) {
        step();
        field.rivals.forEach((r, k) => {
          const c = r.car;
          const v = Math.hypot(c.vx, c.vz);
          if (c.boost > was[k]!) used[k]!++;
          if (r.racer.finish === null && r.racer.boost.charge >= 1 && c.boost === 0) idleFull += DT;
          was[k] = c.boost;
          if (c.drifting) drifted[k]! += v * DT;
          if (race.time > 3 && r.racer.finish === null) standing[k] = v < 3 ? standing[k]! + DT : 0;
          expect(standing[k]).toBeLessThan(6);
          if (i % 24 === 0) expect(Math.abs(ground.terrain.road.nearest(c.x, c.z, 60)!.d)).toBeLessThan(RAIL_D - 0.3);
        });
        if (i % 120 === 0) {
          const now = field.rivals.map((_, k) => k).sort((a, b) => field.rivals[b]!.racer.dist - field.rivals[a]!.racer.dist);
          for (let a = 0; a < order.length; a++) for (let b = a + 1; b < n; b++) if (now.indexOf(order[a]!) > now.indexOf(order[b]!)) passes++;
          order = now;
        }
      }
      for (const r of field.rivals) expect(r.racer.finish, `${name} ${r.name}`).not.toBeNull();
      expect(passes).toBeGreaterThan(15);
      // 공짜로 채우지 않는다
      used.forEach((u, k) => expect(u * RACE.boost.distance).toBeLessThanOrEqual(drifted[k]!));
      // 바를 부지런히 모으고, 가득 찬 채로 오래 들고 다니지 않는다
      expect(used.reduce((a, b) => a + b, 0) / n).toBeGreaterThan(level === 'easy' ? 1 : 1.5);
      expect(idleFull / n).toBeLessThan(level === 'easy' ? 25 : 10);
    }
  }, 60000);

  it('어려울수록 빠르고, 플레이어가 어디에 있든 똑같이 달린다', () => {
    const at60 = (level: Level, dist = -30) => {
      const m = match('drive', level);
      for (let i = 0; i < 63 / DT; i++) {
        m.step();
        if (m.race.phase === 'racing') m.race.me.dist = dist;
      }
      return m.field.rivals.map((r) => r.racer.dist);
    };
    const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
    const normal = at60('normal');
    // 바로 옆(160m 안)에 있을 때만 피하느라 달라진다
    expect(at60('normal', 9000)).toEqual(normal);
    expect(mean(at60('easy'))).toBeLessThan(mean(normal));
    expect(mean(at60('hard'))).toBeGreaterThan(mean(normal));
  }, 60000);

  it('길에 서 있는 내 차를 피해 간다', () => {
    for (const [name, s, d] of [['bench', 500, -8.75], ['bench', 300, -5.25], ['노을', 300, -5.25], ['노을', 900, 1.75], ['drive', 900, -5.25], ['Z9', 1500, 1.75]] as const) {
      const { step, field } = match(name, 'normal', [s, d]);
      let worst = 0;
      for (let i = 0; i < (20 + s / 30) / DT; i++) worst = Math.max(worst, step());
      for (const r of field.rivals) expect(r.racer.dist, `${name} ${s} ${d} ${r.name}`).toBeGreaterThan(s + 50);
      expect(worst, `${name} ${s} ${d}`).toBeLessThan(5);
    }
  }, 60000);

  it('막혀서 못 가는 차는 1초 시동이 꺼진 채 복귀한다', () => {
    const { step, field, race } = match('bench', 'normal');
    while (race.time < 5) step();
    const r = field.rivals[0]!;
    r.car.heading += Math.PI; // 거꾸로 세우고 계속 붙잡는다
    let stalled = false;
    for (let i = 0; i < 4 / DT && !stalled; i++) {
      r.car.vx = r.car.vz = 0;
      step();
      stalled = r.racer.stall > 0;
    }
    expect(stalled).toBe(true);
    const from = r.racer.dist;
    for (let i = 0; i < 4 / DT; i++) step();
    expect(r.racer.dist).toBeGreaterThan(from + 20);
  });

  it('출발 자리는 내 자리만 비우고, 이름과 색이 서로 다르다', () => {
    const { field, race } = match('bench', 'easy');
    expect(race.racers).toHaveLength(12);
    for (const r of field.rivals) expect(Math.hypot(r.car.x - race.slot.x, r.car.z - race.slot.z)).toBeGreaterThan(3);
    expect(new Set(field.rivals.map((r) => r.name)).size).toBe(AI.count);
    expect(DRIVERS.length).toBe(AI.count);
  });
});
