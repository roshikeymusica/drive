import { describe, expect, it } from 'vitest';
import { RACE } from '../src/config/race';
import { seedFromText } from '../src/core/random';
import { Track } from '../src/modes/track';
import { createCar, stepCar } from '../src/vehicle/physics';
import { defaultTuning } from '../src/config/tuning';
import { WorldGround } from '../src/world/worldGround';
import { Course, finishZ } from '../src/world/gen/course';
import { MAP_STYLES, MAP_STYLE_IDS, mapStyleId, type MapStyleId } from '../src/world/gen/mapStyle';
import { Road } from '../src/world/gen/road';
import { depthIn, junctionAt } from '../src/world/gen/sites';

const seeds = Array.from({ length: 200 }, (_, i) => seedFromText(`성격${i}`));

/** 출발선과 결승선 사이의 급커브 길이 합 */
function sharp(road: Road): number {
  const course = new Course(road);
  return new Track(course).corners.reduce((n, c) => n + Math.max(0, Math.min(c.to, course.length) - Math.max(c.from, 0)), 0);
}

/** 코스에서 오르내린 높이의 합 */
function climb(road: Road): number {
  let sum = 0;
  for (let k = 0; k < 4; k++) {
    const { y } = road.segment(k);
    for (let i = 1; i < y.length; i++) sum += Math.abs(y[i]! - y[i - 1]!);
  }
  return sum;
}

describe('맵 성격', () => {
  it('비율의 합은 1이고, 네 가지가 고루 나온다', () => {
    for (const id of MAP_STYLE_IDS) expect(Object.values(MAP_STYLES[id].mix).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    const ids = Array.from({ length: 2000 }, (_, i) => mapStyleId(seedFromText(`고루${i}`)));
    for (const id of MAP_STYLE_IDS) expect(ids.filter((x) => x === id).length / ids.length).toBeCloseTo(0.25, 1);
  });

  it('시드의 성격은 바뀌지 않는다', () => {
    // 이 값이 달라지면 이미 공유된 시드의 맵이 모두 바뀐다
    expect(['노을', 'drive', 'bench', 'abc123', 'Z9'].map((s) => MAP_STYLES[mapStyleId(seedFromText(s))].name)).toMatchInlineSnapshot(`
      [
        "롤러코스터",
        "종합",
        "종합",
        "종합",
        "종합",
      ]
    `);
  });

  it('어느 구간부터 만들어도 같은 길이 나온다', () => {
    for (const seed of seeds.slice(0, 40)) {
      const ks = [0, 1, 2, 3, 4, -1, 9];
      const a = new Road(seed);
      const there = ks.map((k) => a.segment(k));
      const b = new Road(seed);
      expect([...ks].reverse().map((k) => b.segment(k)).reverse()).toEqual(there);
      for (const [i, k] of ks.entries()) expect(new Road(seed).segment(k)).toEqual(there[i]);
    }
  });

  it('구조물 사이의 거리는 들쭉날쭉하고, 구조물 자리는 곧다', () => {
    const gaps: number[] = [];
    for (const seed of seeds) {
      const road = new Road(seed);
      for (let k = 1; k < 6; k++) {
        const j = junctionAt(seed, k)!;
        gaps.push(junctionAt(seed, k + 1)!.z - j.z);
        for (let z = j.z - j.half - 10; z <= j.z + j.half + 10; z += 8) {
          expect(Math.abs(road.nearest(road.xAt(z), z, 5)!.curvature)).toBeLessThan(1 / 800);
        }
      }
    }
    expect(Math.min(...gaps)).toBeGreaterThan(1300);
    expect(Math.min(...gaps)).toBeLessThan(1800);
    expect(Math.max(...gaps)).toBeGreaterThan(2900);
  });

  it('뜨는 언덕은 곧은 곳에만 있고, 급커브, 구조물, 출발선, 결승선에서 떨어져 있고, 내려앉을 곳이 보인다', () => {
    let count = 0;
    for (const seed of seeds) {
      const road = new Road(seed);
      const finish = finishZ(road);
      for (let k = 0; k < 5; k++) for (const top of road.segment(k).hops) {
        count++;
        for (let z = top - 180; z <= top + 250; z += 5) expect(Math.abs(road.nearest(road.xAt(z), z, 5)!.curvature)).toBeLessThan(1 / 420);
        for (const n of [k, k + 1]) {
          const j = junctionAt(seed, n);
          if (j) expect(depthIn(j, top)).toBeLessThan(-200);
        }
        expect(top - RACE.start).toBeGreaterThan(500);
        expect(Math.abs(top - finish)).toBeGreaterThan(200);
        // 90m 앞에서 본 눈높이에서 꼭대기 너머로 땅이 보인다
        const eye = road.elevation(top - 90) + 1.95;
        for (let d = 60; d <= 140; d += 20) expect(eye + ((road.elevation(top) - eye) * (90 + d)) / 90).toBeLessThan(road.elevation(top + d) + 0.01);
      }
    }
    expect(count).toBeGreaterThan(100);
  });

  it('빠르게 넘으면 살짝 뜨고, 곧은 길 안에 내려앉는다', () => {
    const seed = seeds.find((s) => new Road(s).segment(1).hops.length > 0)!;
    const ground = new WorldGround(seed, true);
    const { road } = ground.terrain;
    const top = road.segment(1).hops[0]!;
    const fly = (v: number) => {
      const p = road.spot(top - 120);
      const car = { ...createCar(p.x, p.z, p.heading), y: p.y, vx: Math.sin(p.heading) * v, vz: Math.cos(p.heading) * v, forwardSpeed: v };
      let air = 0;
      let landed = 0;
      while (car.z < top + 230) {
        stepCar(car, { throttle: 1, brake: 0, steer: 0, handbrake: false }, defaultTuning(), 1 / 120, ground);
        if (car.grounded) continue;
        air += 1 / 120;
        landed = car.z - top;
      }
      return { air, landed };
    };
    expect(fly(25).air).toBe(0);
    const fast = fly(73);
    expect(fast.air).toBeGreaterThan(0.2);
    expect(fast.air).toBeLessThan(1);
    expect(fast.landed).toBeLessThan(120);
  });

  it('어떤 맵이든 급커브가 모자라지 않고, 성격답게 생겼다', () => {
    const by = Object.fromEntries(MAP_STYLE_IDS.map((id) => [id, { sharp: 0, climb: 0, n: 0 }])) as Record<MapStyleId, { sharp: number; climb: number; n: number }>;
    for (const seed of seeds) {
      const road = new Road(seed);
      const long = sharp(road);
      expect(long, String(seed)).toBeGreaterThanOrEqual(RACE.minSharp);
      const sum = by[mapStyleId(seed)];
      sum.sharp += long;
      sum.climb += climb(road);
      for (let k = 0; k < 4; k++) expect(Math.min(...road.segment(k).y)).toBeGreaterThan(6.9); // 바다에 잠기지 않는다
      sum.n++;
    }
    const mean = (id: MapStyleId, key: 'sharp' | 'climb') => by[id][key] / by[id].n;
    for (const id of ['highway', 'coaster', 'mixed'] as const) expect(mean('mountain', 'sharp')).toBeGreaterThan(mean(id, 'sharp') * 1.3);
    for (const id of ['mountain', 'coaster', 'mixed'] as const) expect(mean('highway', 'sharp')).toBeLessThan(mean(id, 'sharp'));
    for (const id of ['mountain', 'highway', 'mixed'] as const) expect(mean('coaster', 'climb')).toBeGreaterThan(mean(id, 'climb') * 1.3);
  });
});
