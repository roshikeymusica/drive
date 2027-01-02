import { expect, it } from 'vitest';
import { defaultTuning } from '../src/config/tuning';
import { collide } from '../src/vehicle/collision';
import { createCar } from '../src/vehicle/physics';
import { CHUNK, generateChunk } from '../src/world/gen/chunk';
import { bankOf } from '../src/world/gen/road';
import { SEGMENT } from '../src/world/gen/segments';
import { depthIn, junctionAt } from '../src/world/gen/sites';
import { BRIDGE_WALL, LANE_WIDTH, PAVED_HALF, RAIL_D, TUNNEL_WALL } from '../src/world/gen/width';
import { Broken, Obstacles } from '../src/world/obstacles';
import { WorldGround } from '../src/world/worldGround';

const SEEDS = Array.from({ length: 12 }, (_, i) => i * 7919 + 13);

it('여러 시드에서 나무, 바위, 절벽, 건물, 기둥, 땅이 도로와 가드레일 안쪽에 들어오지 않는다', () => {
  let things = 0;
  for (const seed of SEEDS) {
    const ground = new WorldGround(seed);
    const t = ground.terrain;
    const obstacles = new Obstacles(t, new Broken());
    for (let z = 20; z < SEGMENT * 4.2; z += 12) {
      const p = t.road.spot(z);
      const j = t.junction(z);
      const site = j && j.kind !== 'rest' && depthIn(j, z) > 0 ? j.kind : null;
      const wall = site === 'tunnel' ? TUNNEL_WALL : site === 'bridge' ? BRIDGE_WALL : RAIL_D;
      const seen = new Set();
      for (const d of [-PAVED_HALF, -4, 4, PAVED_HALF]) {
        const x = p.x + Math.cos(p.heading) * d;
        const zz = z - Math.sin(p.heading) * d;
        for (const o of obstacles.near(x, zz)) {
          if (seen.has(o) || o.top < p.y - 1) continue; // 다리 밑에 있는 것
          if (site === 'tunnel' && o.item.y > p.y + 8) continue; // 터널 위의 산에 있는 것
          seen.add(o);
          things++;
          // 길에서 가장 가까운 모서리까지의 거리
          const { box } = o;
          const points = box
            ? [-1, 1].flatMap((a) => [-1, 1].map((b) => [
              o.item.x + Math.cos(box.rot) * a * box.halfX + Math.sin(box.rot) * b * box.halfZ,
              o.item.z - Math.sin(box.rot) * a * box.halfX + Math.cos(box.rot) * b * box.halfZ,
            ]))
            : [[o.item.x, o.item.z]];
          for (const [ox, oz] of points) {
            const hit = t.road.nearest(ox!, oz!, 40);
            if (hit) expect(Math.abs(hit.d) - (box ? 0 : o.radius), `시드 ${seed} z${Math.round(z)} ${o.item.kind}`).toBeGreaterThan(wall - 0.25);
          }
        }
        // 땅이 포장 위로 솟지 않고, 차는 포장을 딛는다
        if (!site) {
          const surface = p.y - bankOf(t.road.nearest(x, zz, 20)!.curvature) * d;
          expect(ground.landHeight(x, zz), `시드 ${seed} z${z} d${d}`).toBeLessThan(surface + 0.05);
        }
        expect(ground.paved(x * 0.999 + p.x * 0.001, zz * 0.999 + z * 0.001, p.y + 0.3)).toBe(true);
      }
    }
  }
  expect(things).toBeGreaterThan(500);
});

it('여섯 차로 어디로 가도 터널, 다리, 휴게소에서 벽이나 기둥에 걸리지 않는다', () => {
  for (const seed of SEEDS) {
    const ground = new WorldGround(seed);
    const road = ground.terrain.road;
    const obstacles = new Obstacles(ground.terrain, new Broken());
    for (let k = 1; k <= 3; k++) {
      const j = junctionAt(seed, k)!;
      for (let z = j.z - j.half - 40; z <= j.z + j.half + 40; z += 3) {
        for (const lane of [-2.5, -1.5, -0.5, 0.5, 1.5, 2.5]) {
          const p = road.spot(z);
          const d = lane * LANE_WIDTH;
          const x = p.x + Math.cos(p.heading) * d;
          const zz = z - Math.sin(p.heading) * d;
          const car = { ...createCar(x, zz, p.heading), y: ground.height(x, zz, p.y + 0.3) };
          expect(Math.abs(car.y - p.y), `${j.kind} z${z} 차로 ${lane}`).toBeLessThan(0.9);
          expect(ground.rail(x, zz, car.y)).toBeNull();
          expect(collide(car, obstacles.near(x, zz), defaultTuning())).toEqual([]);
        }
      }
    }
  }
});

it('터널 앞뒤의 기운 길가에서 땅이 지워지지 않는다', () => {
  let banked = 0;
  for (const seed of SEEDS) {
    const { terrain: t } = new WorldGround(seed);
    const j = [1, 2, 3].map((k) => junctionAt(seed, k)!).find((q) => q.kind === 'tunnel')!;
    for (const cz of [Math.floor((j.z - j.half) / CHUNK), Math.floor((j.z + j.half) / CHUNK)]) {
      const mid = Math.floor(t.road.xAt((cz + 0.5) * CHUNK) / CHUNK);
      for (const cx of [mid - 1, mid, mid + 1]) {
        const { positions, bore } = generateChunk(t, cx, cz, 0).ground ?? {}; // 물속뿐인 청크에는 땅이 없다
        if (!positions || !bore) continue;
        for (let v = 0; v < 65 * 65; v++) {
          const z = cz * CHUNK + positions[v * 3 + 2]!;
          if (depthIn(j, z) > -8 || Math.abs(bore[v * 2]!) > 14) continue;
          if (Math.abs(bankOf(t.road.nearest(cx * CHUNK + positions[v * 3]!, z, 20)!.curvature)) > 0.03) banked++;
          expect(bore[v * 2 + 1], `시드 ${seed} z${z}`).toBeLessThan(-0.05);
        }
      }
    }
  }
  expect(banked).toBeGreaterThan(100);
});
