import { describe, expect, it } from 'vitest';
import { RACE } from '../src/config/race';
import { defaultTuning } from '../src/config/tuning';
import { clamp, wrapAngle } from '../src/core/math';
import { seedFromText } from '../src/core/random';
import { Race, Racer, ahead, formatTime, rankOf } from '../src/modes/race';
import { collide } from '../src/vehicle/collision';
import { createCar, stepCar } from '../src/vehicle/physics';
import { Course, finishZ } from '../src/world/gen/course';
import { generateChunk, CHUNK } from '../src/world/gen/chunk';
import { depthIn, junctionAt, junctionNear } from '../src/world/gen/sites';
import { Terrain } from '../src/world/gen/terrain';
import { RAIL_D } from '../src/world/gen/width';
import { Broken, Obstacles } from '../src/world/obstacles';
import { WorldGround } from '../src/world/worldGround';

// m54 는 산길, m76 은 고속, m70 은 롤러코스터
const SEEDS = ['노을', 'drive', 'bench', 'abc123', 'Z9', 'm54', 'm76', 'm70'].map(seedFromText);
const DT = 1 / 120;
const idle = { throttle: 0, brake: 0, steer: 0, handbrake: false };
const course = (seed: number) => new Course(new Terrain(seed, true).road);

describe('코스', () => {
  it('길이는 9~10km 쯤이고, 결승선은 구조물에서 떨어져 있다', () => {
    for (let i = 0; i < 40; i++) {
      const c = course(seedFromText(`코스${i}`));
      expect(c.length).toBeGreaterThan(8800);
      expect(c.length).toBeLessThan(10400);
      const z = finishZ(c.road);
      const j = junctionNear(c.road.seed, z);
      if (j) expect(depthIn(j, z)).toBeLessThan(-60);
    }
  });
  it('거리와 자리가 서로 맞고, 계산한 순서와 상관없다', () => {
    for (const seed of SEEDS) {
      const a = course(seed);
      const b = course(seed);
      for (let s = a.length + 200; s > -60; s -= 97) {
        for (const d of [-9, 0, 9]) {
          const p = a.spot(s, d);
          expect(Math.abs(a.at(p.x, p.z) - s)).toBeLessThan(1);
          expect(b.spot(s, d)).toEqual(p);
        }
      }
    }
  });
  it('레이스 맵도 길 모양은 Free 와 같다', () => {
    for (const seed of SEEDS) for (const k of [0, 2]) {
      expect(new Terrain(seed, true).road.segment(k)).toEqual(new Terrain(seed).road.segment(k));
    }
  });
});

describe('레이스 맵의 가드레일', () => {
  it('벽과 난간이 없는 곳에는 양쪽 모두 그려진다', () => {
    for (const seed of SEEDS.slice(0, 2)) {
      const t = new Terrain(seed, true);
      for (let k = 0; k < 4; k++) {
        const r = t.road.segment(k);
        for (let i = 0; i < r.count - 1; i++) for (const side of [-1, 1] as const) {
          if (t.road.hasRail(r, i, side)) continue;
          const j = t.junction(r.z[i]!)!;
          expect(j.kind).not.toBe('rest');
          expect(depthIn(j, r.z[i]!)).toBeGreaterThan(0);
          expect(depthIn(j, r.z[i + 1]!)).toBeGreaterThan(0);
        }
      }
      const count = (w: boolean) => {
        const q = new Terrain(seed, w);
        let n = 0;
        for (const dx of [-1, 0, 1]) n += (generateChunk(q, Math.floor(q.road.xAt(600) / CHUNK) + dx, Math.floor(600 / CHUNK), 0).props.rail?.matrices.length ?? 0) / 16;
        return n;
      };
      expect(count(true)).toBeGreaterThan(count(false));
    }
  });

  it.each(SEEDS)('어떤 각도로 최고 속도로 박아도, 밖으로 밀려나도 안으로 돌아온다 (시드 %i)', (seed) => {
    const t = defaultTuning();
    const ground = new WorldGround(seed, true);
    const c = new Course(ground.terrain.road);
    const obstacles = new Obstacles(ground.terrain, new Broken());
    const spots = [0, 700, 1500, 3000, 5500, 8200, c.length];
    // 터널, 다리, 휴게소의 들머리, 가운데, 나가는 곳
    for (const k of [1, 2, 3]) {
      const { z } = junctionAt(seed, k)!;
      const mid = c.at(ground.terrain.road.xAt(z), z);
      for (let o = -100; o <= 100; o += 20) spots.push(mid + o);
    }
    for (const s of spots) for (const side of [-1, 1]) for (const angle of [0.15, 0.5, 1, 1.57, 2.4]) for (const d of [0, 6, 16]) {
      const p = c.spot(s, side * d);
      const heading = p.heading + side * angle;
      const car = { ...createCar(p.x, p.z, heading), vx: Math.sin(heading) * t.topSpeed, vz: Math.cos(heading) * t.topSpeed };
      car.y = ground.height(p.x, p.z);
      let out = 0;
      for (let i = 0; i < 150; i++) {
        stepCar(car, { throttle: 1, brake: 0, steer: side * 0.3, handbrake: false }, t, DT, ground);
        collide(car, obstacles.near(car.x, car.z), t);
        const h = ground.terrain.road.nearest(car.x, car.z, 40)!;
        if (i > 0) out = Math.max(out, Math.abs(h.d)); // 첫 계산 전에는 일부러 밖에 둔 것도 있다
      }
      expect(out, `s${s} d${side * d} 각도 ${angle}`).toBeLessThan(RAIL_D - 0.3);
      // 벽에 박은 힘으로 튀어 오르지 않는다
      if (d < 16) expect(Math.abs(car.y - ground.terrain.road.nearest(car.x, car.z, 40)!.y), `s${s} 각도 ${angle}`).toBeLessThan(1.5);
    }
  });
});

describe('레이스 흐름', () => {
  it('출발 자리 12개가 세 차로에 9m 간격으로 놓이고 모두 출발선 뒤다', () => {
    const c = course(SEEDS[0]!);
    const all = Array.from({ length: 12 }, (_, i) => c.grid(i)).map((p) => c.at(p.x, p.z));
    all.forEach((s, i) => expect(s).toBeCloseTo(-3 - Math.floor(i / 3) * 9, 0));
  });

  it('카운트다운 동안에는 가속이 막히고, 끝나면 기록이 0부터 시작한다', () => {
    const r = new Race(course(SEEDS[0]!));
    const keys = { throttle: 1, brake: 0, steer: 0, handbrake: false };
    const car = createCar(r.slot.x, r.slot.z);
    r.begin(car);
    let t = 0;
    while (r.phase === 'countdown') {
      expect(r.control(keys, car).throttle).toBe(0);
      r.step(DT, car, keys);
      t += DT;
    }
    expect(t).toBeCloseTo(RACE.countdown, 1);
    expect(r.time).toBe(0);
    expect(r.control(keys, car).throttle).toBe(1);
  });

  it('복귀하면 1초 멈추고, 다시 눌러도 늘거나 줄지 않고, 앞으로 가지 않는다', () => {
    for (const seed of SEEDS) {
      const c = course(seed);
      for (let s = -20; s < c.length; s += 333) for (const d of [-11, 0, 11]) {
        const me = new Racer(c);
        const at = c.spot(s, d);
        me.place(at);
        const p = me.respawn()!;
        expect(c.at(p.x, p.z)).toBeLessThan(me.dist);
        expect(c.at(p.x, p.z)).toBeGreaterThan(me.dist - 3);
        me.step(0.5, 1, createCar(p.x, p.z), idle);
        expect(me.respawn()).toBeNull();
        expect(me.stall).toBeCloseTo(0.5);
        me.step(0.5, 1.5, createCar(p.x, p.z), idle);
        expect(me.stall).toBe(0);
      }
    }
  });

  it('순위: 먼저 들어온 차, 그다음 더 멀리 간 차', () => {
    const [a, b, c, d] = [{ dist: 9, finish: 181 }, { dist: 9, finish: 180 }, { dist: 5, finish: null }, { dist: 6, finish: null }] as const;
    const all = [a, b, c, d];
    expect(all.map((x) => rankOf(x, all))).toEqual([2, 1, 4, 3]);
    expect(ahead(c, c)).toBe(false);
  });

  it('기록 표시', () => {
    expect(formatTime(0)).toBe('0:00.00');
    expect(formatTime(183.456)).toBe('3:03.45');
  });

  it('처음부터 끝까지 달려 완주한다', () => {
    const t = defaultTuning();
    for (const seed of SEEDS) {
      const ground = new WorldGround(seed, true);
      const c = new Course(ground.terrain.road);
      const obstacles = new Obstacles(ground.terrain, new Broken());
      const race = new Race(c);
      const car = { ...createCar(race.slot.x, race.slot.z, race.slot.heading), y: ground.height(race.slot.x, race.slot.z) };
      race.begin(car);
      let hits = 0;
      for (let i = 0; i < 400 / DT && race.phase !== 'done'; i++) {
        const v = Math.hypot(car.vx, car.vz);
        const look = 8 + v * 0.45;
        const aim = c.spot(race.me.dist + look, -5.25);
        const angle = wrapAngle(Math.atan2(aim.x - car.x, aim.z - car.z) - car.heading);
        const yaw = Math.min((v / 2.6) * 0.62, t.corneringGrip / Math.max(v, 3), t.maxYawRate);
        const steer = clamp((2 * Math.sin(angle) * v) / look / Math.max(yaw, 0.05), -1, 1);
        let limit = Infinity;
        for (let a = 0; a < 170; a += 10) {
          const p = c.spot(race.me.dist + a, 0);
          const k = Math.abs(ground.terrain.road.nearest(p.x, p.z, 5)!.curvature);
          limit = Math.min(limit, Math.sqrt((t.corneringGrip * 0.75) / Math.max(k, 1e-6) + 36 * Math.max(0, a - v * 0.1)));
        }
        const keys = { throttle: v < limit - 0.5 ? 1 : 0, brake: v > limit + 1 ? 1 : 0, steer, handbrake: false };
        stepCar(car, race.control(keys, car), t, DT, ground);
        hits += collide(car, obstacles.near(car.x, car.z), t).length;
        race.step(DT, car, keys);
      }
      expect(race.phase).toBe('done');
      expect(hits).toBe(0);
      expect(race.me.finish).toBeGreaterThan(135);
      expect(race.me.finish).toBeLessThan(240);
    }
  });
});
