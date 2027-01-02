import { describe, expect, it } from 'vitest';
import { seedFromText } from '../src/core/random';
import { CHUNK, LOD_CELLS, generateChunk } from '../src/world/gen/chunk';
import { MAP_STYLES } from '../src/world/gen/mapStyle';
import { Road, bankOf } from '../src/world/gen/road';
import { GRASS_STRIDE, generateGrass } from '../src/world/gen/grass';
import { BUSHES, CLIFFS, CLIFF_CELL, CLIFF_SHAPE, PLANT_CELL_SIZE, ROCKS, TREES, cliffAt, cliffPoint, plantAt } from '../src/world/gen/plants';
import { depthIn } from '../src/world/gen/sites';
import { Terrain } from '../src/world/gen/terrain';
import { FLAT_HALF, LANE, PAVED_HALF, RAIL_D } from '../src/world/gen/width';
import { FIXTURES, fixturesAt, polePair, type Fixture } from '../src/world/gen/roadside';
import { Broken, Obstacles } from '../src/world/obstacles';
import { WorldGround } from '../src/world/worldGround';
import { createCar, stepCar } from '../src/vehicle/physics';
import { defaultTuning } from '../src/config/tuning';
import { clamp, wrapAngle } from '../src/core/math';

// m54 는 산길, m76 은 고속, m70 은 롤러코스터
const SEEDS = ['노을', 'drive', '1', 'abc123', 'Z9', 'm54', 'm76', 'm70'].map(seedFromText);

/** 길 주변 청크 목록 (아주 먼 곳과 반대 방향 포함) */
function places(t: Terrain): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const cz of [-20, -1, 0, 1, 9, 10, 400, 195312]) {
    const cx = Math.floor(t.road.xAt((cz + 0.5) * CHUNK) / CHUNK);
    for (const dx of [-1, 0, 1]) out.push([cx + dx, cz, 0]);
    out.push([cx + 3, cz, 2], [cx, cz, 3]);
  }
  return out;
}

describe('같은 시드는 항상 같은 맵', () => {
  it('방문 순서가 달라도 청크 내용이 완전히 같다', () => {
    for (const seed of SEEDS.slice(0, 2)) {
      const a = new Terrain(seed);
      const list = places(a);
      const first = list.map(([x, z, l]) => generateChunk(a, x, z, l));
      // 거꾸로, 다른 곳을 들렀다가, 매번 새로 만들어서
      const b = new Terrain(seed);
      const reversed = [...list].reverse().map(([x, z, l]) => generateChunk(b, x, z, l)).reverse();
      for (let k = 50; k < 90; k++) b.road.segment(k);
      const again = list.map(([x, z, l]) => generateChunk(b, x, z, l));
      const alone = list.map(([x, z, l]) => generateChunk(new Terrain(seed), x, z, l));
      expect(reversed).toEqual(first);
      expect(again).toEqual(first);
      expect(alone).toEqual(first);
      expect(first.some((c) => c.road)).toBe(true);
      expect(first.some((c) => c.props.pine)).toBe(true);
    }
  });

  it('시드가 다르면 맵도 다르다', () => {
    const make = (s: number) => generateChunk(new Terrain(s), 0, 3, 0).ground?.positions;
    expect(make(SEEDS[0]!)).not.toEqual(make(SEEDS[1]!));
  });
});

describe('풀', () => {
  it('심은 순서와 상관없이 같은 자리에 나고, 포장도로 위에는 없다', () => {
    const seed = SEEDS[0]!;
    const a = new WorldGround(seed);
    const tiles = [0, 1, 2, 40].flatMap((tz) => {
      const tx = Math.floor(a.terrain.road.xAt(tz * 32 + 16) / 32);
      return [[tx, tz], [tx + 1, tz]] as [number, number][];
    });
    const first = tiles.map(([x, z]) => generateGrass(a, x, z));
    const b = new WorldGround(seed);
    expect([...tiles].reverse().map(([x, z]) => generateGrass(b, x, z)).reverse()).toEqual(first);
    let count = 0;
    for (const t of first) {
      for (let i = 0; i < t.blades.length; i += GRASS_STRIDE, count++) {
        expect(a.terrain.road.nearest(t.tx * 32 + t.blades[i]!, t.tz * 32 + t.blades[i + 2]!, PAVED_HALF + 0.2)).toBeNull();
      }
    }
    expect(count).toBeGreaterThan(3000);
  });
});

describe('도로', () => {
  const ks = [...Array.from({ length: 40 }, (_, i) => i - 10), 5000, -5000];

  it('급격히 꺾이지 않고, 겹치지 않고, 너무 가파르지 않다', () => {
    const kinds = new Set<string>();
    for (const seed of SEEDS) {
      const road = new Road(seed);
      for (const k of ks) {
        const r = road.segment(k);
        r.kinds.forEach((kind) => kinds.add(kind));
        for (let i = 1; i < r.count; i++) {
          expect(r.z[i]! > r.z[i - 1]!).toBe(true); // 늘 앞으로만 간다 → 겹칠 수 없다
          expect(Math.abs(r.curvature[i]!)).toBeLessThan(1 / 70);
          expect(Math.abs(r.curvature[i]! - r.curvature[i - 1]!)).toBeLessThan(0.003); // 서서히 굽는다
          expect(Math.abs(r.heading[i]!)).toBeLessThan(57 * (Math.PI / 180));
          expect(Math.abs(r.y[i]! - r.y[i - 1]!) / 4).toBeLessThan(road.style === MAP_STYLES.coaster ? 0.2 : 0.13);
        }
      }
    }
    expect([...kinds].sort()).toEqual(['drift', 'gentle', 'medium', 's', 'straight']);
  });

  it('구간 이음새가 매끄럽다', () => {
    const road = new Road(SEEDS[0]!);
    for (const k of ks) {
      const a = road.segment(k);
      const b = road.segment(k + 1);
      const n = a.count - 1;
      expect([a.x[n], a.z[n], a.y[n], a.heading[n]]).toEqual([b.x[0], b.z[0], b.y[0], b.heading[0]]);
      expect(Math.abs(a.heading[n - 1]!)).toBeLessThan(0.005);
      expect(Math.abs(b.heading[1]!)).toBeLessThan(0.005);
      expect(a.s[n]! % 12 < 1e-6 || 12 - (a.s[n]! % 12) < 1e-6).toBe(true);
    }
  });

  it('길은 항상 바다 위에 있고 땅이 길을 덮지 않는다', () => {
    for (const seed of SEEDS) {
      const t = new Terrain(seed);
      for (const k of [-3, 0, 1, 2, 7, 800]) {
        const r = t.road.segment(k);
        for (let i = 0; i < r.count; i += 3) {
          expect(r.y[i]!).toBeGreaterThan(5);
          const site = t.junction(r.z[i]!);
          if (site && site.kind !== 'rest' && depthIn(site, r.z[i]!) > -3) continue; // 터널과 다리는 따로 본다
          for (const d of [-PAVED_HALF, 0, PAVED_HALF]) {
            const x = r.x[i]! + Math.cos(r.heading[i]!) * d;
            const z = r.z[i]! - Math.sin(r.heading[i]!) * d;
            const surface = r.y[i]! - bankOf(r.curvature[i]!) * d;
            for (const [lod, drop] of [[0, 0.12], [1, 0.35]] as const) {
              const ground = meshHeight(t, x, z, CHUNK / LOD_CELLS[lod], drop);
              expect(ground).toBeLessThan(surface - 0.02);
              if (lod === 0) expect(ground).toBeGreaterThan(surface - 0.4);
            }
          }
        }
      }
    }
  });
});

/** 삼각형으로 그려진 땅의 높이 */
function meshHeight(t: Terrain, x: number, z: number, step: number, drop: number): number {
  const i = Math.floor(x / step);
  const j = Math.floor(z / step);
  const u = x / step - i;
  const v = z / step - j;
  const h = (a: number, b: number) => t.height((i + a) * step, (j + b) * step, drop);
  const h10 = h(1, 0);
  const h01 = h(0, 1);
  return u + v <= 1 ? h(0, 0) * (1 - u - v) + h10 * u + h01 * v : h(1, 1) * (u + v - 1) + h10 * (1 - v) + h01 * (1 - u);
}

it('화면에 그리는 차로 맵을 달려도 땅에 박히거나 길을 잃지 않는다', () => {
  for (const seed of SEEDS) {
    const g = new WorldGround(seed);
    const road = g.terrain.road;
    const p = g.recover(road.xAt(30), 30, 0);
    const c = { ...createCar(p.x, p.z, p.heading), y: p.y };
    const tuning = defaultTuning();
    let off = 0;
    let air = 0;
    for (let i = 0; i < 120 * 60; i++) {
      // 앞쪽 길을 보고 핸들을 꺾는 간단한 자동 운전
      const v = Math.hypot(c.vx, c.vz);
      const look = road.nearest(c.x + Math.sin(c.heading) * (7 + v * 0.4), c.z + Math.cos(c.heading) * (7 + v * 0.4), 60)!;
      const aim = Math.atan2(look.x - Math.cos(look.heading) * LANE - c.x, look.z + Math.sin(look.heading) * LANE - c.z);
      let safe = 75;
      for (let m = 0; m < v * 2.5; m += 15) {
        const zz = c.z + m;
        const bend = Math.abs(road.nearest(road.xAt(zz), zz, 5)!.curvature);
        safe = Math.min(safe, Math.sqrt(10 / Math.max(bend, 1e-4) + 2 * 10 * m));
      }
      stepCar(c, { throttle: v < safe ? 1 : 0, brake: v > safe * 1.1 ? 1 : 0, steer: clamp(wrapAngle(aim - c.heading) * 5, -1, 1), handbrake: false }, tuning, 1 / 120, g);
      if (!c.paved) off++;
      if (!c.grounded) air++;
      expect(Math.abs(c.y - g.height(c.x, c.z))).toBeLessThan(3);
    }
    expect(c.z).toBeGreaterThan(1400);
    expect(off / (120 * 60)).toBeLessThan(0.05);
    expect(air / (120 * 60)).toBeLessThan(0.05);
  }
});

it('가드레일을 전속력으로 들이받아도 뚫고 나가지 않는다', () => {
  const g = new WorldGround(SEEDS[0]!);
  const road = g.terrain.road;
  let tried = 0;
  for (let k = 0; k < 4; k++) {
    const r = road.segment(k);
    for (let i = 20; i < r.count - 60; i += 40) {
      if (![0, 8, 16, 24].every((n) => road.hasRail(r, i + n))) continue;
      tried++;
      const h = r.heading[i]! - 0.6; // 바다 쪽으로
      const c = { ...createCar(r.x[i], r.z[i], h), y: r.y[i]!, vx: Math.sin(h) * 70, vz: Math.cos(h) * 70, forwardSpeed: 70 };
      for (let n = 0; n < 100; n++) {
        stepCar(c, { throttle: 1, brake: 0, steer: 0, handbrake: false }, defaultTuning(), 1 / 120, g);
        expect(road.nearest(c.x, c.z, 30)!.d).toBeGreaterThan(-RAIL_D);
      }
      expect(Math.hypot(c.vx, c.vz)).toBeGreaterThan(20);
    }
  }
  expect(tried).toBeGreaterThan(5);
});

it('길가 시설은 길을 막지 않고, 땅에 붙어 있고, 서로 겹치지 않고, 보이는 자리에서 부딪힌다', () => {
  const seen = new Map<string, number>();
  for (const seed of SEEDS.slice(0, 3)) {
    const t = new Terrain(seed);
    const g = new WorldGround(seed);
    const broken = new Broken();
    const obstacles = new Obstacles(t, broken);
    for (const k of [-3, 0, 1, 2, 800]) {
      const r = t.road.segment(k);
      const near: Fixture[] = [];
      for (let i = 0; i < r.count - 1; i++) {
        for (const f of fixturesAt(t, r, i)) {
          seen.set(f.kind, (seen.get(f.kind) ?? 0) + 1);
          expect(Math.abs(t.road.nearest(f.x, f.z, 30)!.d)).toBeGreaterThan(RAIL_D - 0.2);
          const land = g.landHeight(f.x, f.z);
          expect(f.y - land).toBeLessThan(0.3); // 밑동은 0.3m 넘게 묻혀 있다
          expect(f.y - land).toBeGreaterThan(-0.3);
          for (const o of near) expect(Math.hypot(o.x - f.x, o.z - f.z)).toBeGreaterThan(0.75);
          near.push(f);
          if (near.length > 12) near.shift();
          const match = () => obstacles.near(f.x, f.z).find((o) => o.code === f.code);
          expect(match()!.item).toMatchObject({ kind: f.kind, x: f.x, z: f.z });
          expect(f.code).toBeLessThan(65536);
        }
      }
    }
  }
  expect([...seen.keys()].sort()).toEqual([...FIXTURES].sort());
});

it('전깃줄은 늘 전봇대에서 전봇대로 이어진다', () => {
  const t = new Terrain(SEEDS[0]!);
  let wires = 0;
  for (let k = 0; k < 6; k++) {
    const r = t.road.segment(k);
    for (let i = 0; i < r.count - 1; i++) {
      const pair = polePair(t, r, i);
      if (!pair?.to) continue;
      wires++;
      const { to } = pair;
      const stands = fixturesAt(t, to.segment, to.piece).find((f) => f.kind === 'pole')!;
      expect([stands.x, stands.y, stands.z]).toEqual([to.x, to.y, to.z]);
      const gap = Math.hypot(to.x - pair.from.x, to.z - pair.from.z);
      expect(gap).toBeGreaterThan(15);
      expect(gap).toBeLessThan(65);
    }
  }
  expect(wires).toBeGreaterThan(50);
});

describe('나무, 바위, 절벽', () => {
  it('길을 막지 않고, 떠 있거나 파묻히지 않고, 종류가 고루 나온다', () => {
    const seen = new Set<string>();
    for (const seed of SEEDS) {
      const t = new Terrain(seed);
      for (let z = 0; z < 6000; z += 8) {
        const x0 = t.road.xAt(z);
        for (let d = -80; d <= 80; d += 8) {
          const p = plantAt(t, Math.floor((x0 + d) / PLANT_CELL_SIZE), Math.floor(z / PLANT_CELL_SIZE));
          if (!p) continue;
          seen.add(p.kind);
          const site = t.junction(p.z);
          if (!(site?.kind === 'tunnel' && depthIn(site, p.z) > 20)) expect(t.road.nearest(p.x, p.z, FLAT_HALF)).toBeNull();
          const gap = p.y - t.height(p.x, p.z);
          expect(gap).toBeLessThanOrEqual(0);
          expect(gap).toBeGreaterThan(-1.4);
        }
      }
      for (let gz = 0; gz < 500; gz++) {
        const gx0 = Math.floor(t.road.xAt(gz * CLIFF_CELL) / CLIFF_CELL);
        for (let gx = gx0 - 6; gx <= gx0 + 6; gx++) {
          const c = cliffAt(t, gx, gz);
          if (!c) continue;
          seen.add(c.kind);
          const { half, high, out, rim } = CLIFF_SHAPE[c.kind];
          // 속이 빈 뒤쪽은 모두 땅속에 있고, 앞면은 드러나 있다
          for (const p of rim) {
            const [x, y, z] = cliffPoint(c, p);
            expect(y).toBeLessThan(t.height(x, z));
          }
          const [fx, fy, fz] = cliffPoint(c, [0, high * 0.45, out * 0.6]);
          expect(fy).toBeGreaterThan(t.height(fx, fz));
          for (const px of [-half, 0, half]) {
            const [x, , z] = cliffPoint(c, [px, 0, out]);
            if (t.junction(z)?.kind !== 'tunnel') expect(t.road.nearest(x, z, RAIL_D + 2)).toBeNull();
          }
        }
      }
    }
    for (const kind of [...TREES, ...BUSHES, ...ROCKS, ...CLIFFS]) expect(seen, kind).toContain(kind);
  });
});
