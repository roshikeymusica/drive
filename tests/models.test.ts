import { NodeIO, type Node } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { expect, it } from 'vitest';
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
