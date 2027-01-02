import { describe, expect, it } from 'vitest';
import { RACE } from '../src/config/race';
import { defaultTuning } from '../src/config/tuning';
import { seedFromText } from '../src/core/random';
import { Field } from '../src/modes/field';
import { Race, Racer } from '../src/modes/race';
import { Track } from '../src/modes/track';
import { keepInside } from '../src/vehicle/crash';
import { createCar, stepCar, type CarState } from '../src/vehicle/physics';
import { Course, finishZ } from '../src/world/gen/course';
import { WARN, extrasOf } from '../src/world/gen/extras';
import { depthIn, junctionNear } from '../src/world/gen/sites';
import { LANE, LANE_WIDTH } from '../src/world/gen/width';
import { WorldGround } from '../src/world/worldGround';

const DT = 1 / 120;
const IDLE = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const worldOf = (name: string) => {
  const ground = new WorldGround(seedFromText(name), true);
  return { ground, road: ground.terrain.road, course: new Course(ground.terrain.road) };
};
const names = Array.from({ length: 24 }, (_, i) => `m${i + 1}`);
const put = (ground: WorldGround, course: Course, s: number, d: number, v: number, turn = 0): CarState => {
  const p = course.spot(s, d);
  const heading = p.heading + turn;
  return { ...createCar(p.x, p.z, heading), y: ground.height(p.x, p.z), vx: Math.sin(heading) * v, vz: Math.cos(heading) * v };
};

describe('발판과 공사 구간의 자리', () => {
  it('같은 시드면 항상 같고, 길을 어떤 순서로 만들었든 같다', () => {
    for (const name of names.slice(0, 8)) {
      const a = worldOf(name);
      const b = worldOf(name);
      for (const s of [9000, 300, 5200, 2600, 7400]) {
        const p = b.course.spot(s, 0);
        b.ground.height(p.x, p.z);
      }
      expect(extrasOf(b.road)).toEqual(extrasOf(a.road));
      expect(b.course.pads).toEqual(a.course.pads);
    }
  });

  it('Free 에는 없다', () => {
    for (const name of names) expect(extrasOf(new WorldGround(seedFromText(name)).terrain.road)).toEqual({ works: [], pads: [] });
  });

  it('공사 구간은 1~2차로만 막고, 앞뒤에 급커브, 구조물, 뜨는 언덕, 출발선, 결승선이 없다', () => {
    let count = 0;
    for (const name of names) {
      const { road } = worldOf(name);
      for (const w of extrasOf(road).works) {
        count++;
        expect([1, 2]).toContain(w.lanes);
        expect(w.from).toBeGreaterThan(RACE.start + 500);
        expect(w.to).toBeLessThan(finishZ(road) - 400);
        for (let z = w.from - WARN; z < w.to + 50; z += 10) {
          expect(Math.abs(road.nearest(road.xAt(z), z, 5)!.curvature)).toBeLessThan(1 / 260);
          const j = junctionNear(road.seed, z);
          expect(j !== null && depthIn(j, z) > 0).toBe(false);
          for (const top of road.segment(road.indexAt(z)).hops) expect(Math.abs(top - z)).toBeGreaterThan(100);
        }
      }
    }
    expect(count).toBeGreaterThan(24);
  });

  it('발판은 커브 바깥쪽 끝 차로에 있고 공사 구간과 떨어져 있다', () => {
    let count = 0;
    for (const name of names) {
      const { road } = worldOf(name);
      const { works, pads } = extrasOf(road);
      for (const p of pads) {
        count++;
        const k = road.nearest(road.xAt(p.z), p.z, 5)!.curvature;
        expect(Math.sign(p.d)).toBe(-Math.sign(k));
        expect(Math.abs(p.d)).toBeCloseTo(LANE_WIDTH * 2.5);
        for (const w of works) expect(p.z < w.from - 100 || p.z > w.to).toBe(true);
      }
    }
    expect(count).toBeGreaterThan(48);
  });
});

describe('충전 발판의 규칙', () => {
  const { ground, course } = worldOf('m39');
  const pad = course.pads[0]!;
  /** 발판 위를 곧게 지나간다 */
  const cross = (r: Racer, car: CarState, d = pad.d) => {
    for (let s = pad.s - 12; s < pad.s + 12; s += 0.5) {
      const p = course.spot(s, d);
      Object.assign(car, { x: p.x, z: p.z, grounded: true });
      r.step(DT, 0, car, IDLE);
    }
  };

  it('밟으면 25% 차고, 같은 차는 한 번만, 다른 차는 그대로 받는다', () => {
    const car = put(ground, course, pad.s - 20, pad.d, 0);
    const a = new Racer(course);
    const b = new Racer(course);
    a.place(car);
    b.place(car);
    cross(a, car);
    expect(a.boost.charge).toBeCloseTo(0.25);
    cross(a, car);
    expect(a.boost.charge).toBeCloseTo(0.25);
    cross(b, car);
    expect(b.boost.charge).toBeCloseTo(0.25);
    a.place(car);
    cross(a, car);
    expect(a.boost.charge).toBeCloseTo(0.25);
  });

  it('비켜 가면 받지 않는다', () => {
    const car = put(ground, course, pad.s - 20, pad.d, 0);
    const r = new Racer(course);
    r.place(car);
    cross(r, car, pad.d - Math.sign(pad.d) * LANE_WIDTH);
    expect(r.boost.charge).toBe(0);
  });

  it('부스트를 쓰는 중이거나 가득 차 있으면 받지 않고, 나중에 다시 밟으면 받는다', () => {
    const car = put(ground, course, pad.s - 20, pad.d, 0);
    const r = new Racer(course);
    r.place(car);
    r.boost.charge = 1;
    cross(r, car);
    expect(r.taken.size).toBe(0);
    r.boost.charge = 0;
    car.boost = 2;
    cross(r, car);
    expect(r.boost.charge).toBe(0);
    car.boost = 0;
    r.boost.charge = 0.9;
    cross(r, car);
    expect(r.boost.charge).toBe(1);
    expect(r.taken.size).toBe(1);
  });
});

describe('공사 구간의 규칙', () => {
  const sites = names.flatMap((name) => {
    const w = worldOf(name);
    return extrasOf(w.road).works.map((works) => ({ ...w, works, s: w.course.at(w.road.xAt(works.from), works.from) }));
  }).slice(0, 12);

  it('막힌 차로로 그대로 달려도 벽에 밀려 옆으로 비켜 가고, 벽 너머로 가거나 갇히지 않는다', () => {
    for (const { ground, course, road, works, s } of sites) for (const turn of [0, 0.15]) {
      const car = put(ground, course, s - 30, works.side * LANE_WIDTH * 2.5, 60, turn * works.side);
      const inner = LANE_WIDTH * (3 - works.lanes);
      for (let i = 0; i < 8 * 120 && course.at(car.x, car.z) < s + works.to - works.from - 25; i++) {
        const h = road.nearest(car.x, car.z, 60)!;
        const aim = course.spot(course.at(car.x, car.z) + 25, works.side * LANE_WIDTH * 2.5);
        const way = Math.atan2(aim.x - car.x, aim.z - car.z) - car.heading;
        stepCar(car, { ...IDLE, throttle: 1, steer: Math.max(-1, Math.min(1, Math.atan2(Math.sin(way), Math.cos(way)) * 3)) }, defaultTuning(), DT, ground);
        keepInside(car, ground);
        if (h.z > works.from + 55 && h.z < works.to - 25) expect(h.d * works.side).toBeLessThan(inner + 0.3);
      }
      expect(course.at(car.x, car.z)).toBeGreaterThan(s + works.to - works.from - 26);
    }
  });

  it('막히지 않은 차로는 아무것도 막지 않는다', () => {
    for (const { ground, course, works, s } of sites) for (let a = -50; a < works.to - works.from; a += 5) {
      for (const d of [-works.side * LANE_WIDTH * 2.5, -works.side * LANE_WIDTH * 0.5, works.side * LANE_WIDTH * 0.5]) {
        const p = course.spot(s + a, d);
        expect(ground.rail(p.x, p.z)).toBeNull();
      }
    }
  });

  it('복귀하는 자리는 막히지 않은 차로이고, 바로 앞에서도 막히지 않는다', () => {
    for (const { ground, course, works, s } of sites) for (let a = -40; a < works.to - works.from; a += 15) {
      const race = new Race(course);
      const at = course.spot(s + a, works.side * LANE);
      race.me.place(at);
      const p = race.respawn(race.me, [course.spot(s + a, -works.side * LANE)])!;
      const d = course.road.nearest(p.x, p.z, 60)!.d;
      for (const on of [0, 20, 40]) {
        const q = course.spot(course.at(p.x, p.z) + on, d);
        expect(ground.rail(q.x, q.z)).toBeNull();
      }
    }
  });

  it('레이싱 라인은 막힌 곳을 지나지 않고, 발판을 노리는 선은 발판을 모두 지난다', () => {
    for (const { ground, course, works, s } of sites.slice(0, 5)) {
      const track = new Track(course);
      for (let a = -20; a < works.to - works.from + 20; a += 4) for (const pads of [false, true]) {
        const p = course.spot(s + a, track.racingLine(s + a, pads).side);
        expect(ground.rail(p.x, p.z)).toBeNull();
      }
      for (const pad of course.pads) expect(Math.abs(track.racingLine(pad.s, true).side - pad.d)).toBeLessThan(1);
    }
  });
});

describe('AI 와 길 위의 변수', () => {
  it('11대가 모두 복귀 없이 완주하고, 발판도 쓴다', () => {
    let pads = 0;
    for (const name of ['m39', 'm65']) {
      const { ground, course } = worldOf(name);
      const race = new Race(course);
      const field = new Field(race, ground, defaultTuning(), seedFromText(name), 'hard');
      const me = { ...createCar(9999, -9999, 0), y: -999 };
      race.begin(race.slot);
      race.phase = 'racing';
      while (race.time < 260 && field.rivals.some((r) => r.racer.finish === null)) {
        race.time += DT;
        field.step(DT, me);
        for (const r of field.rivals) expect(r.racer.stall).toBe(0);
      }
      for (const r of field.rivals) expect(r.racer.finish).not.toBeNull();
      pads += field.rivals.reduce((n, r) => n + r.racer.taken.size, 0);
    }
    expect(pads).toBeGreaterThan(4);
  }, 60000);

  it('길에 서 있는 차 바로 뒤에 멈춰 서도 갇히지 않고 비켜 간다', () => {
    const { ground, course } = worldOf('p14');
    const race = new Race(course);
    const field = new Field(race, ground, defaultTuning(), seedFromText('p14'), 'normal');
    const me = put(ground, course, 900, -LANE, 0);
    race.begin(race.slot);
    race.phase = 'racing';
    while (race.time < 47) {
      race.time += DT;
      field.step(DT, me);
    }
    for (const r of field.rivals) expect(r.racer.dist).toBeGreaterThan(950);
  }, 60000);

  it('친구 Duel 의 두 사람이 따로 만든 맵에서 벽과 발판이 똑같다', () => {
    const a = worldOf('m39');
    const b = worldOf('m39');
    const [w] = extrasOf(a.road).works;
    for (let z = w!.from - 20; z < w!.to + 20; z += 3) for (let d = -14; d <= 14; d += 1.7) {
      const p = a.course.spot(a.course.at(a.road.xAt(z), z), d);
      expect(b.ground.rail(p.x, p.z)).toEqual(a.ground.rail(p.x, p.z));
    }
    expect(b.course.pads).toEqual(a.course.pads);
  });
});
