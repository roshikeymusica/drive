import { NodeIO, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { expect, it } from 'vitest';
import { BUSHES, CLIFFS, CLIFF_SHAPE, ROCKS, TREES } from '../src/world/gen/plants';
import { BOARDS } from '../src/world/boards';
import { WHEEL_RADIUS } from '../src/vehicle/physics';

const read = async (name: string) => {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  return (await io.read(`public/models/${name}.glb`)).getRoot();
};

const visit = (nodes: Node[], fn: (n: Node) => void) => nodes.forEach((n) => n.traverse(fn));

it('차 모델: 게임과 약속한 부품, 크기, 삼각형 수', async () => {
  const root = await read('car');
  const nodes = root.listScenes()[0]!.listChildren();
  const byName = new Map(root.listNodes().map((n) => [n.getName(), n]));
  for (const name of ['body', 'brake_light', 'wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR']) expect(byName.has(name), name).toBe(true);

  // 왼쪽이 +X, 앞이 +Z, 바퀴 중심이 회전축
  for (const [side, x, z] of [['FL', 1, 1], ['FR', -1, 1], ['RL', 1, -1], ['RR', -1, -1]] as const) {
    const t = byName.get(`wheel_${side}`)!.getTranslation();
    expect(Math.sign(t[0])).toBe(x);
    expect(Math.sign(t[2])).toBe(z);
    expect(t[1]).toBeCloseTo(WHEEL_RADIUS, 3);
  }
  const min = [9, 9, 9];
  const max = [-9, -9, -9];
  let triangles = 0;
  const mul = (m: number[], p: number[]) => [0, 1, 2].map((r) => m[r]! * p[0]! + m[r + 4]! * p[1]! + m[r + 8]! * p[2]! + m[r + 12]!);
  visit(nodes, (n) => {
    for (const p of n.getMesh()?.listPrimitives() ?? []) {
      triangles += p.getIndices()!.getCount() / 3;
      const pos = p.getAttribute('POSITION')!;
      const e: number[] = [];
      for (let i = 0; i < pos.getCount(); i++) {
        const w = mul(n.getWorldMatrix() as number[], pos.getElement(i, e));
        for (let a = 0; a < 3; a++) {
          min[a] = Math.min(min[a]!, w[a]!);
          max[a] = Math.max(max[a]!, w[a]!);
        }
      }
    }
  });
  expect(triangles).toBeLessThanOrEqual(100_000);
  expect(min[1]).toBeCloseTo(0, 1); // 바닥이 y=0
  expect(max[2]! - min[2]!).toBeGreaterThan(4.2); // 길이
  expect(max[2]! - min[2]!).toBeLessThan(4.7);
  expect(max[1]!).toBeLessThan(1.35);
  expect(max[0]! + min[0]!).toBeCloseTo(0, 1); // 좌우 대칭
  for (const t of root.listTextures()) expect(t.getMimeType()).toBe('image/ktx2');
});

it('도로 시설: 필요한 모델이 다 있고, 크기가 맞고, 개당 삼각형 3천 이하다', async () => {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const root = (await io.read(new URL('../public/models/roadside.glb', import.meta.url).pathname)).getRoot();
  const box = (name: string) => {
    const node = root.listNodes().find((n) => n.getName() === name)!;
    expect(node, name).toBeTruthy();
    const m = node.getWorldMatrix();
    const min = [99, 99, 99];
    const max = [-99, -99, -99];
    let triangles = 0;
    for (const p of node.getMesh()!.listPrimitives()) {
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
  const top: Record<string, [number, number]> = {
    rail: [0.75, 0.9], rail_a: [0.7, 0.9], rail_b: [0.75, 0.9], marker: [0.95, 1.1], lamp: [7.5, 9], pole: [9.5, 10.5],
    sign_left: [2.7, 3.1], sign_right: [2.7, 3.1], sign_rock: [2.7, 3.1], chev_left: [1.7, 2], chev_right: [1.7, 2],
  };
  for (const [name, [lo, hi]] of Object.entries(top)) {
    const b = box(name);
    expect(b.triangles, name).toBeLessThanOrEqual(3000);
    expect(b.max[1], name).toBeGreaterThan(lo);
    expect(b.max[1], name).toBeLessThan(hi);
    if (name !== 'rail_a') expect(b.min[1], name).toBeLessThanOrEqual(-0.3); // 밑동이 땅속까지 이어진다
  }
  for (const name of ['rail_far', 'rail_a_far', 'rail_b_far', 'marker_far', 'lamp_far', 'pole_far']) expect(box(name).triangles).toBeLessThan(200);
  expect(box('rail').max[2]).toBeCloseTo(4, 1);
  expect(box('lamp').min[0]).toBeLessThan(-2); // 팔이 길 쪽(-X)으로 뻗는다
  expect(root.listMaterials().map((m) => m.getName()).sort()).toEqual(['asphalt', 'roadside']);
  for (const t of root.listTextures()) expect(t.getMimeType()).toBe('image/ktx2');
});

it('자연물: 세 단계 모형이 다 있고, 삼각형 수를 지키고, 게임에 적어 둔 크기와 맞는다', async () => {
  const root = await read('nature');
  const info = (name: string) => {
    const node = root.listNodes().find((n) => n.getName() === name);
    expect(node, name).toBeTruthy();
    const m = node!.getWorldMatrix();
    const min = [99, 99, 99];
    const max = [-99, -99, -99];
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
  for (const [kinds, limit] of [[TREES, 8000], [BUSHES, 500], [ROCKS, 5000], [CLIFFS, 5000]] as const) {
    for (const kind of kinds) {
      const [near, mid, far] = ['', '_mid', '_far'].map((k) => info(kind + k)) as [ReturnType<typeof info>, ReturnType<typeof info>, ReturnType<typeof info>];
      expect(near.triangles, kind).toBeLessThanOrEqual(limit);
      expect(mid.triangles, kind).toBeLessThan(near.triangles * 0.5);
      expect(far.triangles, kind).toBeLessThan(mid.triangles * 0.5);
      expect(near.min[1], kind).toBeLessThan(0); // 밑동은 땅속까지
    }
  }
  for (const k of ['grass', 'grass_mid', 'grass_far']) expect(info(k).triangles).toBeLessThanOrEqual(500);
  // 먼 나무 그림의 높이, 절벽의 크기는 모델에서 잰 값과 같아야 한다
  TREES.forEach((k, i) => expect(BOARDS[i]![1]).toBeCloseTo(info(k).max[1]! + 0.15, 1));
  for (const k of CLIFFS) {
    const b = info(k);
    expect(CLIFF_SHAPE[k].high).toBeCloseTo(b.max[1]!, 0);
    expect(CLIFF_SHAPE[k].half).toBeCloseTo((b.max[0]! - b.min[0]!) / 2, 0);
  }
  for (const t of root.listTextures()) expect(t.getMimeType()).toBe('image/ktx2');
});

it('상대 차 모델: 내 차와 크기가 같고, 삼각형 수를 지키고, 그림은 들어 있지 않다', async () => {
  const root = await read('rivals');
  const car = (await read('car')).listMaterials().map((m) => m.getName());
  const count = { near: 0, far: 0 };
  const reach = [0, 0, 0];
  for (const n of root.listNodes()) {
    if (!n.getMesh()) continue;
    const level = n.getName().startsWith('near_') ? 'near' : 'far';
    const wheel = n.getName().endsWith('wheel');
    for (const p of n.getMesh()!.listPrimitives()) {
      count[level] += (p.getIndices()!.getCount() / 3) * (wheel ? 4 : 1);
      expect(car).toContain(p.getMaterial()!.getName());
      const pos = p.getAttribute('POSITION')!;
      const m = n.getWorldMatrix();
      const e: number[] = [];
      for (let i = 0; i < pos.getCount(); i++) {
        pos.getElement(i, e);
        for (let a = 0; a < 3; a++) reach[a] = Math.max(reach[a]!, Math.abs(m[a]! * e[0]! + m[a + 4]! * e[1]! + m[a + 8]! * e[2]! + m[a + 12]!));
      }
    }
  }
  expect(count.near).toBeLessThanOrEqual(15_000);
  expect(count.far).toBeLessThanOrEqual(2_000);
  expect(reach[1]).toBeGreaterThan(1.1);
  expect(reach[2]).toBeGreaterThan(2.1);
  expect(reach[2]).toBeLessThan(2.35);
  expect(root.listTextures()).toHaveLength(0);
});
