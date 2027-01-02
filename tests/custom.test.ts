import { describe, expect, it } from 'vitest';
import { RACE } from '../src/config/race';
import { defaultTuning } from '../src/config/tuning';
import { seedFromText } from '../src/core/random';
import { Field } from '../src/modes/field';
import { Race } from '../src/modes/race';
import { aiCount, defaultRules, kindOf, lineUpOrder, readGoal, stepGoal } from '../src/modes/rules';
import { Track } from '../src/modes/track';
import { packSnapshot, readSnapshot } from '../src/net/wire';
import { createCar } from '../src/vehicle/physics';
import { Course, baseFinishZ, finishZ, goalZ } from '../src/world/gen/course';
import { WARN, extrasOf } from '../src/world/gen/extras';
import { Road, SHARP } from '../src/world/gen/road';
import { depthIn, junctionNear } from '../src/world/gen/sites';
import { Terrain } from '../src/world/gen/terrain';
import { WorldGround } from '../src/world/worldGround';

const DT = 1 / 120;
const SEEDS = Array.from({ length: 24 }, (_, i) => `custom-${i}`);
const base = (name: string) => new Road(seedFromText(name), true);
const longer = (name: string, goal: number) => new Road(seedFromText(name), true, goalZ(base(name), goal));

describe('결승점 옮기기', () => {
  it('입력한 거리 가까이의 곧은 곳에 두고, 구조물과 언덕, 발판, 공사 구간에서 떨어져 있다', () => {
    const off: number[] = [];
    for (const name of SEEDS) for (const goal of [3000, 12000, 27000, 50000]) {
      const road = longer(name, goal);
      const { length } = new Course(road);
      const z = finishZ(road);
      const where = `${name} ${goal}`;
      off.push(Math.abs(length - goal));
      expect(length, where).toBeGreaterThanOrEqual(RACE.goal.min - 1);
      expect(length, where).toBeLessThanOrEqual(RACE.goal.max + 1);
      for (let a = -40; a <= 40; a += 5) expect(Math.abs(road.nearest(road.xAt(z + a), z + a, 5)!.curvature), where).toBeLessThan(1 / 300);
      for (let a = -60; a <= 60; a += 5) expect(Math.abs(road.nearest(road.xAt(z + a), z + a, 5)!.curvature), where).toBeLessThan(SHARP * 1.01);
      const j = junctionNear(road.seed, z);
      if (j) expect(depthIn(j, z), where).toBeLessThanOrEqual(-40);
      for (const k of [-1, 0, 1]) for (const top of road.segment(road.indexAt(z) + k).hops) expect(Math.abs(top - z), where).toBeGreaterThanOrEqual(120);
      const { works, pads } = extrasOf(road);
      for (const p of pads) expect(z - p.z, where).toBeGreaterThanOrEqual(60);
      for (const w of works) expect(z - w.to, where).toBeGreaterThanOrEqual(40);
    }
    off.sort((a, b) => a - b);
    expect(off[off.length >> 1]).toBeLessThan(500);
    expect(off.at(-1)).toBeLessThan(4000);
  });
  it('따로 정하지 않으면 지금까지와 같은 자리다', () => {
    for (const name of SEEDS) expect(finishZ(base(name))).toBe(baseFinishZ(base(name)));
  });
  it('결승점을 옮겨도 길과, 그 앞의 발판과 공사 구간은 그대로다', () => {
    for (const name of SEEDS) {
      const a = base(name);
      const far = longer(name, 50000);
      const farther = extrasOf(far);
      const finish = finishZ(a);
      expect(farther.pads.filter((p) => p.z < finish)).toEqual(extrasOf(a).pads);
      expect(farther.works.filter((w) => w.from < finish)).toEqual(extrasOf(a).works);
      for (let k = 0; k < 20; k++) expect(far.segment(k).x, `${name} ${k}`).toEqual(a.segment(k).x);
      // 긴 코스끼리도 겹치는 곳은 같다
      for (const goal of [5000, 23000]) {
        const mid = longer(name, goal);
        expect(extrasOf(mid).pads).toEqual(farther.pads.filter((p) => p.z < finishZ(mid)));
        expect(extrasOf(mid).works).toEqual(farther.works.filter((w) => w.from < finishZ(mid)));
      }
    }
  });
  it('청크를 만드는 일꾼처럼 결승선의 z 만 받아도 같은 코스가 된다', () => {
    const road = longer('custom-3', 21000);
    const again = new Terrain(road.seed, true, road.finish).road;
    expect(new Course(again).length).toBe(new Course(road).length);
    expect(extrasOf(again)).toEqual(extrasOf(road));
  });
});

describe('50,000m 코스', () => {
  it('급커브, 발판, 공사 구간이 끝까지 이어진다', () => {
    let pads = 0;
    let works = 0;
    for (const name of SEEDS) {
      const road = longer(name, 50000);
      const course = new Course(road);
      const { corners } = new Track(course);
      for (let g = 0; g < 4; g++) { // 기본 코스만큼씩 묶어서
        const [a, b] = [g * 4, g * 4 + 4].map((k) => course.at(road.xAt(road.border(k)), road.border(k))) as [number, number];
        const sharp = corners.reduce((n, c) => n + Math.max(0, Math.min(c.to, b) - Math.max(c.from, a)), 0);
        expect(sharp, `${name} ${g}`).toBeGreaterThan(RACE.minSharp * 0.85);
      }
      const e = extrasOf(road);
      pads += e.pads.length;
      works += e.works.length;
      for (const p of e.pads) expect(e.works.some((w) => p.z > w.from - WARN && p.z < w.to + 60), name).toBe(false);
      const half = finishZ(road) / 2;
      expect(e.pads.filter((p) => p.z > half).length, name).toBeGreaterThan(3);
    }
    // 기본 코스의 약 5배 길이다
    expect(pads / SEEDS.length).toBeGreaterThan(15);
    expect(works / SEEDS.length).toBeGreaterThan(5);
  });
  it('친구에게 보내는 상태에 50,000m 너머의 자리가 들어간다', () => {
    const car = { ...createCar(120, 54321.5, 0.2), y: 20 };
    const keys = { throttle: 1, brake: 0, steer: 0, handbrake: false };
    const got = readSnapshot(packSnapshot({ round: 1, time: 5, car, keys, jump: 0, ghost: false, seen: 0, hitAt: -1 }))!;
    expect(got.car.z).toBeCloseTo(54321.5, 2);
  });
});

describe('규칙', () => {
  it('출발할 때의 차 수로 정한다', () => {
    const rules = defaultRules();
    expect([1, 2, 3, 12].map(kindOf)).toEqual(['solo', 'duel', 'rank', 'rank']);
    expect(aiCount({ ...rules, cars: 8 }, 1)).toBe(7);
    expect(aiCount({ ...rules, cars: 8 }, 8)).toBe(0);
    expect(aiCount({ ...rules, cars: 8, ai: null }, 3)).toBe(0);
  });
  it('거리를 읽는다', () => {
    expect([' ', '12,000', '9500 m', '100', '999999', '가나다', '-5'].map(readGoal)).toEqual([null, 12000, 9500, 3000, 50000, undefined, undefined]);
    expect([stepGoal(null, 1, 9612), stepGoal(null, -1, 9612), stepGoal(12000, 1, 0), stepGoal(3000, -1, 0), stepGoal(50000, 1, 0)]).toEqual([10000, 9000, 13000, 3000, 50000]);
  });
  it('출발 순서: 모두가 같은 답을 얻고, 역순에서는 지난 판 꼴찌가 맨 앞이다', () => {
    const ids = ['나', '가', '나무', '다'];
    expect(lineUpOrder('join', ids, 1, 0, [])).toEqual(ids);
    expect(lineUpOrder('reverse', ids, 1, 0, [])).toEqual(ids);
    expect(lineUpOrder('reverse', ids, 1, 0, ['다', '떠난 사람', '나'])).toEqual(['나', '다', '가', '나무']);
    const mixed = Array.from({ length: 12 }, (_, round) => lineUpOrder('random', ids, 7, round, []));
    expect(mixed).toEqual(Array.from({ length: 12 }, (_, round) => lineUpOrder('random', ids, 7, round, [])));
    expect(new Set(mixed.map((o) => o[0])).size).toBe(4);
    for (const o of mixed) expect([...o].sort()).toEqual([...ids].sort());
  });

  const stage = (limit: number | null) => {
    const race = new Race(new Course(base('drive')), false, 0, limit);
    const other = race.join();
    const car = { ...createCar(), ...race.slot };
    race.begin(car);
    race.phase = 'racing';
    race.time = 200;
    const tick = () => { race.step(DT, car, { throttle: 0, brake: 0, steer: 0, handbrake: true }); race.settle(); };
    return { race, other, tick };
  };
  it('1등이 들어오고 종료 시간이 지나면 끝나고, 못 들어온 나는 남은 거리로 순위가 매겨진다', () => {
    const { race, other, tick } = stage(30);
    expect(race.closing).toBeNull();
    other.finish = 199;
    expect(race.closing).toBeCloseTo(29, 5);
    for (let t = 0; t < 28.9; t += DT) tick();
    expect(race.phase).toBe('racing');
    for (let t = 0; t < 0.2; t += DT) tick();
    expect([race.phase, race.timeUp, race.rank]).toEqual(['done', true, 2]);
    expect(race.me.finish).toBeNull();
  });
  it('제한이 없으면 기다린다', () => {
    const { race, other, tick } = stage(null);
    other.finish = 199;
    for (let t = 0; t < 130; t += DT) tick();
    expect(race.phase).toBe('racing');
  });
});

describe('차 세우기와 충돌', () => {
  const field = (count: number, slots: number[], seat: number, crash: boolean) => {
    const ground = new WorldGround(seedFromText('drive'), true);
    const race = new Race(new Course(ground.terrain.road), false, seat);
    return { race, ground, field: new Field(race, ground, defaultTuning(), 1, 'normal', count, { slots, crash }) };
  };
  it('정한 자리에 겹치지 않게 선다', () => {
    const { race, field: f } = field(3, [3, 0, 2], 1, true);
    const at = [race.slot, race.course.grid(3), race.course.grid(0), race.course.grid(2)];
    expect([race.slot, ...f.cars()].map((c) => Math.round(c.z * 100))).toEqual(at.map((p) => Math.round(p.z * 100)));
  });
  it('충돌을 끄면 겹쳐도 밀지 않는다', () => {
    for (const crash of [true, false]) {
      const { race, field: f } = field(1, [1], 0, crash);
      const other = f.rivals[0]!.car;
      const me = { ...other, x: other.x + 0.8, vx: -8 };
      race.begin(me);
      f.step(DT, me);
      expect(me.vx === -8).toBe(!crash);
    }
  });
});
