import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { defaultTuning } from '../src/config/tuning';
import { seedFromText } from '../src/core/random';
import { Autopilot } from '../src/modes/autopilot';
import { Field } from '../src/modes/field';
import { FinishCam } from '../src/modes/finishCam';
import { Race } from '../src/modes/race';
import { standings } from '../src/modes/standings';
import { createCar, stepCar } from '../src/vehicle/physics';
import { Course } from '../src/world/gen/course';
import { RAIL_D } from '../src/world/gen/width';
import { WorldGround } from '../src/world/worldGround';

const DT = 1 / 120;
const SEEDS = ['노을', 'drive', 'bench', 'abc123', 'Z9'];
const idle = { throttle: 0, brake: 0, steer: 0, handbrake: false };

describe('순위표', () => {
  const at = (name: string, dist: number, finish: number | null, mine = false) => ({ name, mine, racer: { dist, finish } });
  it('먼저 통과한 차, 나, 아직 못 들어온 차의 순서다', () => {
    const list = standings([at('나', 10000, 170, true), at('가', 8765, null), at('다', 10400, 168.5), at('라', 9980.2, null), at('마', 10200, 169)], 10000, false);
    expect(list.map((r) => `${r.place} ${r.name} ${r.note}`)).toEqual(['1 다 2:48.50', '2 마 2:49.00', '3 나 2:50.00', '4 라 20 m 남음', '5 가 1.2 km 남음']);
    expect(list.filter((r) => r.mine).map((r) => r.place)).toEqual([3]);
  });
  it('포기하면 통과한 차 뒤에서 그 순간의 거리로 세우고, 내 줄에는 포기라고 적는다', () => {
    const list = standings([at('나', 5000, null, true), at('가', 4000, null), at('다', 10000, 168), at('라', 6000, null)], 10000, true);
    expect(list.map((r) => r.name)).toEqual(['다', '라', '나', '가']);
    expect(list[2]!.note).toBe('포기');
  });
});

describe('통과한 뒤', () => {
  /** 결승선 앞에서 시작해 통과하고 나서 seconds 만큼 본다 */
  const run = (name: string, d: number, v: number, turn: number, seconds: number, rivals: boolean, look: (w: ReturnType<typeof world>) => void) => {
    const w = world(name, d, v, turn, rivals);
    const keep = { throttle: 1, brake: 0, steer: 0, handbrake: false };
    let pilot: Autopilot | null = null;
    for (let t = 0; t < 5 + seconds; t += DT) {
      stepCar(w.car, pilot?.keys ?? keep, w.tuning, DT, w.ground);
      w.race.step(DT, w.car, idle);
      w.field?.step(DT, w.car);
      if (w.race.phase !== 'done') continue;
      pilot ??= new Autopilot(w.race, w.field, w.car, 1);
      pilot.step(DT, w.car);
      look(w);
    }
    expect(w.race.phase).toBe('done');
    return w;
  };
  const world = (name: string, d: number, v: number, turn: number, rivals: boolean) => {
    const seed = seedFromText(name);
    const ground = new WorldGround(seed, true);
    const race = new Race(new Course(ground.terrain.road));
    const tuning = defaultTuning();
    const field = rivals ? new Field(race, ground, tuning, seed, 'normal') : null;
    const p = race.course.spot(race.course.length - 15, d);
    const car = { ...createCar(p.x, p.z, p.heading + turn), y: ground.height(p.x, p.z), vx: Math.sin(p.heading) * v, vz: Math.cos(p.heading) * v };
    race.begin(race.slot);
    while (race.phase !== 'racing') race.step(DT, car, idle);
    race.me.place(car);
    field?.rivals.forEach((r, i) => {
      const q = race.course.spot(race.course.length - 30 - i * 7, [-5.25, 1.75, 5.25][i % 3]!);
      Object.assign(r.car, { ...createCar(q.x, q.z, q.heading), y: ground.height(q.x, q.z), vx: Math.sin(q.heading) * 45, vz: Math.cos(q.heading) * 45 });
      r.racer.place(r.car);
      r.driver.reset([-5.25, 1.75, 5.25][i % 3]!);
    });
    return { ground, race, field, car, tuning };
  };

  it('미끄러지며 통과해도 AI 가 이어받아 길을 따라 달리다 선다', () => {
    for (const name of SEEDS) for (const [d, v, turn] of [[-5.25, 60, 0], [8, 45, 0.7], [-9, 30, -0.9], [0, 12, 0]] as const) {
      const w = run(name, d, v, turn, 80, false, ({ car, ground }) => {
        expect(Math.abs(ground.terrain.road.nearest(car.x, car.z, 60)!.d)).toBeLessThan(RAIL_D);
      });
      const past = w.race.me.dist - w.race.course.length;
      expect(past, `${name} ${d}`).toBeGreaterThan(1000);
      expect(past, `${name} ${d}`).toBeLessThan(2300);
      expect(Math.hypot(w.car.vx, w.car.vz)).toBeLessThan(3);
    }
  }, 60000);

  it('카메라는 가드레일 안쪽, 땅 위에 있고, 처음 한 번만 장면이 바뀐다', () => {
    const camera = new THREE.PerspectiveCamera(50, 16 / 9);
    for (const name of SEEDS) for (const d of [-10, -2, 9]) {
      let cam: FinishCam | null = null;
      let tick = 0;
      let time = 0;
      let last = { shot: 0, x: 0, z: 0 };
      const shots: number[] = [];
      run(name, d, 50, 0, 20, true, ({ car, ground, race, field }) => {
        // 느린 화면 3.6초, 그 뒤로는 제 속도
        const real = time < 3.6 ? DT * 4 : DT;
        time += real;
        if (tick++ % 2) return;
        cam ??= new FinishCam(race.course, ground, d);
        const ox = 64;
        const shot = cam.shoot(camera, { x: car.x, z: car.z, px: car.x - ox, pz: car.z - ox, y: car.y, speed: 0, dt: DT * 2, real: real * 2, now: 0, behind: 0 }, time > 3.6, field!.cars());
        if (shot === 2) for (const o of field!.cars()) if (Math.hypot(o.x - camera.position.x - ox, o.z - camera.position.z - ox) < 1) expect(camera.position.y - o.y, name).toBeGreaterThan(1.35);
        const x = camera.position.x + ox;
        const z = camera.position.z + ox;
        expect(Math.abs(ground.terrain.road.nearest(x, z, 60)!.d)).toBeLessThan(11.9);
        expect(camera.position.y).toBeGreaterThan(ground.height(x, z, car.y) + 0.4);
        const far = Math.hypot(x - car.x, z - car.z);
        expect(far).toBeGreaterThan(1.5);
        if (shot !== last.shot) shots.push(shot);
        else if (shot === 2) expect(Math.hypot(x - last.x, z - last.z)).toBeLessThan(3);
        last = { shot, x, z };
      });
      expect(shots).toEqual([1, 2]);
    }
  }, 60000);
});
