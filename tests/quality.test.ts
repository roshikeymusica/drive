import { expect, it } from 'vitest';
import { AutoResolution } from '../src/render/quality';

/** 해상도에 따라 프레임이 달라지는 가상의 그래픽카드로 몇 초 돌려 본다 */
function simulate(auto: AutoResolution, seconds: number, fpsAt: (scale: number) => number): number {
  let changes = 0;
  for (let t = 0; t < seconds;) {
    const dt = 1 / fpsAt(auto.scale);
    t += dt;
    if (auto.tick(dt)) changes++;
  }
  return changes;
}

it('빠르면 그대로 두고, 느려지면 낮추고, 여유가 생기면 되돌린다', () => {
  const auto = new AutoResolution();
  expect(simulate(auto, 20, () => 144)).toBe(0);
  simulate(auto, 15, (s) => Math.min(144, 55 / s ** 2));
  expect(auto.scale).toBeLessThan(0.85);
  expect(auto.scale).toBeGreaterThanOrEqual(0.5);
  simulate(auto, 120, () => 144);
  expect(auto.scale).toBe(1);
});

it('아슬아슬한 컴퓨터에서도 계속 오르내리지 않는다', () => {
  const auto = new AutoResolution();
  simulate(auto, 60, (s) => Math.min(60, 52 / s ** 2) * 0.93);
  expect(simulate(auto, 60, (s) => Math.min(60, 46 / s ** 2))).toBeLessThan(8);
});
