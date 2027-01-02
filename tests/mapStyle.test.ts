import { describe, expect, it } from 'vitest';
import { RACE } from '../src/config/race';
import { seedFromText } from '../src/core/random';
import { Track } from '../src/modes/track';
import { Course } from '../src/world/gen/course';
import { MAP_STYLES, MAP_STYLE_IDS, mapStyleId, type MapStyleId } from '../src/world/gen/mapStyle';
import { Road } from '../src/world/gen/road';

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
