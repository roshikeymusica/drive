import { describe, expect, it } from 'vitest';
import { LEVELS } from '../src/config/ai';
import { SKY_LOOK, TIME_LOOK } from '../src/config/look';
import { defaultTuning } from '../src/config/tuning';
import { seedFromText } from '../src/core/random';
import { Driver } from '../src/modes/driver';
import { Track } from '../src/modes/track';
import { createCar, stepCar, type Ground } from '../src/vehicle/physics';
import { Course } from '../src/world/gen/course';
import { SKIES, TIMES, weatherOf, type SkyId } from '../src/world/gen/weather';
import { WorldGround } from '../src/world/worldGround';

const seeds = Array.from({ length: 4000 }, (_, i) => seedFromText(`하늘-${i}`));
const seedOf = (sky: SkyId) => seeds.find((s) => weatherOf(s).sky === sky)!;

describe('시간대와 날씨', () => {
  it('같은 시드면 항상 같고, 아홉 가지가 다 나오며, 노을이면서 맑은 맵이 가장 많다', () => {
    const count = new Map<string, number>();
    for (const s of seeds) {
      const w = weatherOf(s);
      expect(weatherOf(s)).toEqual(w);
      const key = `${w.time} ${w.sky}`;
      count.set(key, (count.get(key) ?? 0) + 1);
    }
    expect(count.size).toBe(9);
    expect([...count].sort((a, b) => b[1] - a[1])[0]![0]).toBe('dusk clear');
    for (const table of [TIMES, SKIES]) expect(Object.values(table).reduce((n, t) => n + t.weight, 0)).toBeCloseTo(1);
  });

  it('Free 와 레이스가 같은 날씨를 쓴다', () => {
    for (const s of seeds.slice(0, 20)) {
      expect(new WorldGround(s).terrain.road.weather).toEqual(new WorldGround(s, true).terrain.road.weather);
      expect(new WorldGround(s, true).grip).toBe(SKIES[weatherOf(s).sky].grip);
    }
  });

  it('비가 오면 커브와 드리프트에서 도는 힘이 0.85배가 된다', () => {
    const t = defaultTuning();
    const turn = (grip: number, handbrake: boolean) => {
      const ground: Ground = { height: () => 0, paved: () => true, rail: () => null, grip };
      const c = { ...createCar(0, 0, 0), vz: 45 };
      const way = () => Math.atan2(c.vx, c.vz);
      let sum = 0;
      for (let i = 0; i < 150; i++) {
        const before = way();
        const v = Math.hypot(c.vx, c.vz);
        stepCar(c, { throttle: 1, brake: 0, steer: 0.5, handbrake: handbrake && i < 30 }, t, 1 / 120, ground);
        if (i >= 110) sum += (way() - before) * 120 * v;
      }
      return sum / 40;
    };
    for (const drift of [false, true]) {
      const ratio = turn(0.85, drift) / turn(1, drift);
      expect(ratio).toBeGreaterThan(0.78);
      expect(ratio).toBeLessThan(0.93);
    }
  });

  it('AI 가 아는 접지도 물리와 같은 비율로 줄어든다', () => {
    const t = defaultTuning();
    const known = (sky: SkyId) => {
      const d = new Driver(1, 0, 'hard', new Track(new Course(new WorldGround(seedOf(sky), true).terrain.road)), t, 0) as unknown as { t: typeof t; slide: number };
      return [d.t.corneringGrip / t.corneringGrip, d.t.driftTurn / t.driftTurn, d.slide / LEVELS.hard.slide];
    };
    for (const k of known('rain')) expect(k).toBeCloseTo(0.85);
    for (const k of [...known('clear'), ...known('fog')]) expect(k).toBeCloseTo(1);
    expect(t).toEqual(defaultTuning()); // 원래 수치는 덮어쓰지 않는다
  });

  it('안개가 껴도 최고 속도로 4초 앞까지 길이 보인다', () => {
    const ahead = defaultTuning().topSpeed * 4;
    for (const { fog, seaFog } of Object.values(SKY_LOOK)) expect(Math.exp(-ahead * (fog + seaFog))).toBeGreaterThan(0.15);
  });

  it('노을이면서 맑으면 예전 화면의 값을 그대로 쓴다', () => {
    expect(TIME_LOOK.dusk).toMatchObject({ elevation: 5.2, power: 20, redness: 1.45, ozone: 2.6, haze: 1.1, dim: 1, night: 0 });
    expect(SKY_LOOK.clear).toEqual({ sun: 1, veil: 0, shade: 1, fog: 0.00042, seaFog: 0.0011, wet: 0 });
  });
});
