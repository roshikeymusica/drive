import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { expect, it } from 'vitest';
import { defaultTuning } from '../src/config/tuning';
import { seedFromText } from '../src/core/random';
import { collide } from '../src/vehicle/collision';
import { createCar } from '../src/vehicle/physics';
import { BORE_LENGTH, DECK_LENGTH, HALF, HOUSES, JUNCTIONS, SOLIDS, STRUCTURES, junctionAt, structuresAt, type Structure } from '../src/world/gen/sites';
import { Terrain } from '../src/world/gen/terrain';
import { BORE_TOP, BRIDGE_WALL, INSIDE_HALF, PAVED_HALF, RAIL_D, TUNNEL_WALL } from '../src/world/gen/width';
import { Broken, Obstacles } from '../src/world/obstacles';
import { WorldGround } from '../src/world/worldGround';

const SEEDS = ['노을', 'drive', '5', '77', 'Z9', 'm54', 'm76', 'm70'].map(seedFromText);

/** 구조물 안의 자리(왼쪽, 앞)를 세계 좌표로 */
const at = (s: Structure, left: number, front: number): [number, number] => [s.x + s.left[0] * left + s.front[0] * front, s.z + s.left[2] * left + s.front[2] * front];

it('같은 시드는 구조물도 같고, 터널과 다리와 휴게소가 고루 나온다', () => {
  for (const seed of SEEDS) {
    const a = new Terrain(seed);
    const b = new Terrain(seed);
    const there = [-2, 0, 1, 2, 3].map((k) => structuresAt(a, k));
    const back = [3, 2, 1, 0, -2].map((k) => structuresAt(b, k)).reverse();
    expect(back).toEqual(there);
    for (const k of [1, 4, 301]) expect(new Set([0, 1, 2].map((i) => junctionAt(seed, k + i)!.kind)).size).toBe(JUNCTIONS.length);
  }
  expect(structuresAt(new Terrain(SEEDS[0]!), 1)).not.toEqual(structuresAt(new Terrain(SEEDS[1]!), 1));
});

it('터널 위에는 산이 덮여 있고, 다리 밑은 비어 있고, 차는 그 층의 길바닥을 딛는다', () => {
  for (const seed of SEEDS) {
    const ground = new WorldGround(seed);
    const t = ground.terrain;
    for (let k = 1; k <= 6; k++) {
      const j = junctionAt(seed, k)!;
      if (j.kind === 'rest') continue;
      for (let z = j.z - j.half + 16; z <= j.z + j.half - 16; z += 7) {
        for (const d of [-INSIDE_HALF - 0.5, -PAVED_HALF, -5, 0, 5, PAVED_HALF, INSIDE_HALF + 0.5]) {
          const p = t.road.spot(z);
          const x = p.x + Math.cos(p.heading) * d;
          const zz = z - Math.sin(p.heading) * d;
          const land = t.height(x, zz);
          if (j.kind === 'tunnel') expect(land - p.y, `터널 ${k} z${z} d${d}`).toBeGreaterThan(BORE_TOP + 0.4);
          else expect(land, `다리 ${k} z${z} d${d}`).toBeLessThan(p.y - 1.5);
          if (Math.abs(d) > PAVED_HALF) continue;
          expect(Math.abs(ground.height(x, zz, p.y + 0.5) - p.y)).toBeLessThan(0.5);
          expect(ground.paved(x, zz, p.y + 0.5)).toBe(true);
          if (j.kind === 'tunnel') expect(Math.abs(ground.height(x, zz, land + 1) - land)).toBeLessThan(3); // 산 위에 선 차
          else expect(ground.height(x, zz, land)).toBeLessThan(p.y - 1);
        }
      }
    }
  }
});

it('집과 등대는 길을 막지 않고, 평평한 마당에 서 있고, 벽이 차를 막는다', () => {
  const tuning = defaultTuning();
  let houses = 0;
  let towers = 0;
  for (const seed of SEEDS) {
    const t = new Terrain(seed);
    const obstacles = new Obstacles(t, new Broken());
    for (let k = -1; k < 6; k++) {
      for (const s of structuresAt(t, k)) {
        const solids = SOLIDS[s.kind];
        if (!solids) continue;
        for (const [l, f, hl, hf] of solids) {
          // 벽의 네 모서리가 차로에서 떨어져 있다
          for (const a of [-1, 1]) for (const b of [-1, 1]) {
            const [x, z] = at(s, l + a * hl, f + b * hf);
            expect(t.road.nearest(x, z, RAIL_D), `${s.kind} ${k}`).toBeNull();
          }
          // 옆에서 천천히 들이받으면 벽 앞에서 멈춘다
          const [wx, wz] = at(s, l, f + hf + 1.4);
          const car = createCar(wx, wz, Math.atan2(-s.front[0], -s.front[2]));
          car.y = s.y + 0.3;
          [car.vx, car.vz] = [-s.front[0] * 12, -s.front[2] * 12];
          expect(collide(car, obstacles.near(car.x, car.z), tuning).length, `${s.kind} ${k}`).toBeGreaterThan(0);
          expect(-(car.vx * s.front[0] + car.vz * s.front[2])).toBeLessThan(3);
        }
        const lot = s.kind === 'lighthouse' ? [3.2, 4] : [5.5, 6];
        if (s.kind !== 'lighthouse' && !HOUSES.some((h) => h === s.kind)) continue;
        if (s.kind === 'lighthouse') towers++; else houses++;
        for (const a of [-1, 0, 1]) for (const b of [-0.8, 0, 1]) {
          const [x, z] = at(s, a * lot[0]!, b * lot[1]!);
          const gap = s.y - t.height(x, z);
          expect(gap, `${s.kind} ${k} 떠 있음`).toBeLessThan(0.8);
          expect(gap, `${s.kind} ${k} 파묻힘`).toBeGreaterThan(-0.6);
        }
      }
    }
  }
  expect(houses).toBeGreaterThan(60);
  expect(towers).toBeGreaterThan(10);
});

it('구조물 모델: 세 단계 모형이 다 있고, 2만 이하이고, 게임에 적어 둔 크기와 맞는다', async () => {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const root = (await io.read('public/models/structures.glb')).getRoot();
  const info = (name: string) => {
    const node = root.listNodes().find((n) => n.getName() === name);
    expect(node, name).toBeTruthy();
    const m = node!.getWorldMatrix();
    const min = [999, 999, 999];
    const max = [-999, -999, -999];
    let triangles = 0;
    for (const p of node!.getMesh()!.listPrimitives()) {
      triangles += p.getIndices()!.getCount() / 3;
      const pos = p.getAttribute('POSITION')!;
      const e: number[] = [];
      for (let i = 0; i < pos.getCount(); i++) {
        pos.getElement(i, e);
        for (let a = 0; a < 3; a++) {
          const v = m[a]! * e[0]! + m[a + 4]! * e[1]! + m[a + 8]! * e[2]! + m[a + 12]!;
          min[a] = Math.min(min[a]!, v);
          max[a] = Math.max(max[a]!, v);
        }
      }
    }
    return { min, max, triangles };
  };
  for (const kind of STRUCTURES) {
    const [near, mid, far] = [info(kind), info(`${kind}_mid`), info(`${kind}_far`)];
    expect(near.triangles, kind).toBeLessThanOrEqual(20000);
    expect(mid.triangles, kind).toBeLessThan(near.triangles * 0.5);
    expect(far.triangles, kind).toBeLessThan(mid.triangles * 0.5);
    for (const [l, f, hl, hf] of SOLIDS[kind] ?? []) { // 부딪히는 상자가 모형을 벗어나지 않는다
      expect(l + hl, kind).toBeLessThan(near.max[0]! + 0.3);
      expect(l - hl, kind).toBeGreaterThan(near.min[0]! - 0.3);
      expect(f + hf, kind).toBeLessThan(near.max[2]! + 0.3);
      expect(f - hf, kind).toBeGreaterThan(near.min[2]! - 0.3);
    }
    if (kind !== 'bore' && kind !== 'deck') expect(near.min[1], kind).toBeLessThan(-1.4); // 밑동은 땅속까지
  }
  expect(info('bore').max[2]! - info('bore').min[2]!).toBeCloseTo(BORE_LENGTH, 1);
  expect(info('deck').max[2]! - info('deck').min[2]!).toBeCloseTo(DECK_LENGTH, 1);
  expect(info('arch').max[2]).toBeGreaterThan(HALF.bridge);
  expect(HALF.tunnel * 2).toBe(BORE_LENGTH * 19);
  for (const t of root.listTextures()) expect(t.getMimeType()).toBe('image/ktx2');
});

it('터널 벽과 다리 난간은 보이는 자리와 부딪히는 자리가 같다', async () => {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const root = (await io.read('public/models/structures.glb')).getRoot();
  /** 차 높이(바닥에서 0.3~1.3m)를 지나는 삼각형 가운데 길에 가장 가까운 거리 */
  const inner = (name: string) => {
    const node = root.listNodes().find((n) => n.getName() === name)!;
    const m = node.getWorldMatrix();
    let best = Infinity;
    for (const p of node.getMesh()!.listPrimitives()) {
      const pos = p.getAttribute('POSITION')!;
      const index = p.getIndices()!.getArray()!;
      const at = (i: number) => { const e = pos.getElement(i, []); return [0, 1].map((a) => m[a]! * e[0]! + m[a + 4]! * e[1]! + m[a + 8]! * e[2]! + m[a + 12]!); };
      for (let i = 0; i < index.length; i += 3) {
        const t = [0, 1, 2].map((k) => at(index[i + k]!));
        if (Math.max(...t.map((v) => v[1]!)) < 0.3 || Math.min(...t.map((v) => v[1]!)) > 1.3) continue;
        best = Math.min(best, ...t.map((v) => Math.abs(v[0]!)));
      }
    }
    return best;
  };
  for (const [kind, wall] of [['bore', TUNNEL_WALL], ['deck', BRIDGE_WALL]] as const) {
    for (const k of ['', '_mid']) {
      expect(inner(kind + k), kind + k).toBeGreaterThan(wall - 0.15);
      expect(inner(kind + k), kind + k).toBeLessThan(wall + 0.35);
    }
  }
  for (const seed of SEEDS) {
    const g = new WorldGround(seed);
    for (let k = 1; k <= 3; k++) {
      const j = junctionAt(seed, k)!;
      if (j.kind === 'rest') continue;
      const wall = j.kind === 'tunnel' ? TUNNEL_WALL : BRIDGE_WALL;
      for (const side of [1, -1]) {
        const p = g.terrain.road.spot(j.z);
        const hit = (d: number) => g.rail(p.x + side * Math.cos(p.heading) * d, j.z - side * Math.sin(p.heading) * d, p.y + 0.1);
        expect(hit(wall - 1.1)).toBeNull(); // 차 옆면이 벽에 닿기 전
        expect(hit(wall)!.depth).toBeCloseTo(0.95, 1);
      }
    }
  }
});
