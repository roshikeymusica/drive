import { expect, it } from 'vitest';
import { defaultTuning } from '../src/config/tuning';
import { seedFromText } from '../src/core/random';
import { collide } from '../src/vehicle/collision';
import { createCar, sinkCar } from '../src/vehicle/physics';
import { CHUNK, generateChunk, type PropKind } from '../src/world/gen/chunk';
import { CLIFF_CELL, cliffAt } from '../src/world/gen/plants';
import { Terrain } from '../src/world/gen/terrain';
import { Broken, Obstacles, type Obstacle } from '../src/world/obstacles';
import { Gearbox } from '../src/audio/gearbox';
import { parseSettings } from '../src/ui/settings';

const t = defaultTuning();
const thing = (kind: PropKind, x: number, z: number, radius = 0.3): Obstacle => ({
  cx: 0, cz: 0, code: 0, weight: 1, radius, top: 5, breakable: !kind.startsWith('rock'),
  item: { kind, x, y: 0, z, rot: 0, sx: 1, sy: 1, sz: 1, tint: 1 },
});
const moving = (v: number, x = 0) => Object.assign(createCar(x), { vz: v, forwardSpeed: v });

it('빠르면 나무가 부러지고 속도만 조금 잃는다', () => {
  for (const v of [10, 30, 70]) {
    const c = moving(v);
    const hits = collide(c, [thing('pine', 0.3, 2.3)], t);
    expect(hits.map((h) => h.kind)).toEqual(['break']);
    expect(c.vz).toBeLessThan(v);
    expect(c.vz).toBeGreaterThan(v * 0.5);
  }
});

it('느리면 나무에 막히고, 바위는 항상 막는다', () => {
  for (const [v, kind] of [[4, 'pine'], [4, 'rock_a'], [60, 'rock_a']] as const) {
    const c = moving(v);
    const o = thing(kind, 0, 2.6, 0.6);
    for (let i = 0; i < 240; i++) {
      c.z += c.vz / 120;
      for (const h of collide(c, [o], t)) expect(h.kind).toBe('bump');
      expect(c.z).toBeLessThan(2.6 - 2.2); // 뚫고 지나가지 않는다
    }
    expect(c.vz).toBeLessThanOrEqual(0);
  }
});

it('옆으로 비켜 지나가면 아무 일도 없다', () => {
  const c = moving(50);
  expect(collide(c, [thing('pine', 1.4, 0)], t)).toEqual([]);
  expect(c.vz).toBe(50);
});

it('화면에 그려지는 나무와 부딪히는 나무가 같고, 부순 나무는 그 뒤로 걸리지 않는다', () => {
  const terrain = new Terrain(seedFromText('노을'));
  const broken = new Broken();
  const obstacles = new Obstacles(terrain, broken);
  const cz = 5;
  const cx = Math.floor(terrain.road.xAt(cz * CHUNK) / CHUNK) + 1;
  const pines = generateChunk(terrain, cx, cz, 0).props.pine!;
  expect(pines.cells.length).toBeGreaterThan(3);
  pines.cells.forEach((cell, i) => {
    const x = cx * CHUNK + pines.matrices[i * 16 + 12]!;
    const z = cz * CHUNK + pines.matrices[i * 16 + 14]!;
    const match = () => obstacles.near(x, z).find((o) => o.cx === cx && o.cz === cz && o.code === cell);
    expect(match()!.item.x).toBeCloseTo(x, 3);
    expect(match()!.item.z).toBeCloseTo(z, 3);
    broken.add(cx, cz, cell);
    expect(match()).toBeUndefined();
  });
  expect([...broken.inChunk(cx, cz)].length).toBe(pines.cells.length);
  broken.clear();
  expect([...broken.inChunk(cx, cz)]).toEqual([]);
});

it('물에 빠진 차는 느려지며 가라앉고 바닥 아래로는 안 간다', () => {
  const c = Object.assign(moving(40), { y: -0.4, vy: -12 });
  for (let i = 0; i < 120; i++) sinkCar(c, 1 / 120, -6);
  expect(c.vz).toBeLessThan(5);
  expect(c.y).toBeLessThan(-1.5);
  expect(c.y).toBeGreaterThanOrEqual(-6);
});

it('변속기는 가속하며 차례로 올라가고 일정한 속도에서 왔다 갔다 하지 않는다', () => {
  const g = new Gearbox();
  const seen: number[] = [];
  for (let i = 0; i < 1200; i++) {
    g.update(i / 1200, 1, 0, 1 / 60);
    if (seen.at(-1) !== g.gear) seen.push(g.gear);
  }
  expect(seen).toEqual([0, 1, 2, 3, 4]);
  for (const v of [0.1, 0.166, 0.3, 0.47, 0.69, 0.9]) {
    for (let i = 0; i < 300; i++) g.update(v, 1, 0, 1 / 60);
    const settled = g.gear;
    for (let i = 0; i < 300; i++) { g.update(v, 1, 0, 1 / 60); expect(g.gear).toBe(settled); }
  }
});

it('저장된 설정이 깨졌거나 이상해도 기본값으로 열린다', () => {
  const base = parseSettings(null, 'high');
  for (const bad of ['', 'null', '{{', '[]', '{"quality":"toString","volume":"x","shake":null}']) expect(parseSettings(bad, 'high')).toEqual(base);
  expect(parseSettings('{"quality":"low","ssao":true,"volume":9}', 'high')).toMatchObject({ quality: 'low', ssao: true, motionBlur: false, volume: 1 });
});

it('절벽 조각은 차를 막는다', () => {
  const terrain = new Terrain(seedFromText('77'));
  const obstacles = new Obstacles(terrain, new Broken());
  let tried = 0;
  for (let gz = 0; gz < 300; gz++) {
    const gx0 = Math.floor(terrain.road.xAt(gz * CLIFF_CELL) / CLIFF_CELL);
    for (let gx = gx0; gx <= gx0 + 3; gx++) {
      const cliff = cliffAt(terrain, gx, gz);
      if (!cliff) continue;
      // 가운데 덩어리를 비탈 아래쪽에서 들이받는다
      const wall = obstacles.near(cliff.x, cliff.z).find((o) => o.item.kind === cliff.kind && Math.hypot(o.item.x - cliff.x, o.item.z - cliff.z) < 2.5);
      expect(wall).toBeTruthy();
      const gap = wall!.radius + 2;
      const c = createCar(wall!.item.x + Math.sin(cliff.rot) * gap);
      c.z = wall!.item.z + Math.cos(cliff.rot) * gap;
      c.y = terrain.height(c.x, c.z);
      if (c.y < wall!.item.y - 3) continue; // 차가 닿지 않는 높은 곳
      tried++;
      c.heading = cliff.rot + Math.PI;
      c.vx = Math.sin(c.heading) * 20;
      c.vz = Math.cos(c.heading) * 20;
      expect(collide(c, [wall!], t).map((h) => h.kind)).toEqual(['bump']);
      expect(Math.sin(c.heading) * c.vx + Math.cos(c.heading) * c.vz).toBeLessThanOrEqual(0.01);
    }
  }
  expect(tried).toBeGreaterThan(5);
});
