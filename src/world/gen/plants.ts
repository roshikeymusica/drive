import { clamp, lerp } from '../../core/math';
import { hash } from '../../core/random';
import { depthIn } from './sites';
import type { Terrain } from './terrain';
import { FLAT_HALF, LOT_EDGE } from './width';

/** 땅에 나 있는 것들의 자리. 시드와 칸 좌표로만 정해지고, 화면과 충돌 계산이 같이 쓴다. */
export const TREES = ['pine', 'pine_b', 'cypress', 'oak'] as const;
export const BUSHES = ['bush', 'bush_b'] as const;
export const ROCKS = ['rock_a', 'rock_b', 'rock_c', 'rock_d', 'rock_e'] as const;
export const CLIFFS = ['cliff_a', 'cliff_b', 'cliff_c'] as const;
export type TreeKind = (typeof TREES)[number];
export type RockKind = (typeof ROCKS)[number];
export type CliffKind = (typeof CLIFFS)[number];
export type PlantKind = TreeKind | RockKind | (typeof BUSHES)[number];

export const isTree = (kind: string): kind is TreeKind => (TREES as readonly string[]).includes(kind);
export const isRock = (kind: string): kind is RockKind => (ROCKS as readonly string[]).includes(kind);

/** 나무나 바위가 하나 들어갈 수 있는 칸의 크기 */
export const PLANT_CELL_SIZE = 8;

/** 땅에 놓인 것 하나 */
export interface Placed<K extends string = string> {
  kind: K;
  x: number;
  y: number;
  z: number;
  rot: number;
  sx: number;
  sy: number;
  sz: number;
  tint: number;
}
export type Plant = Placed<PlantKind>;

/** 길, 집터, 휴게소를 피하는지. 깊은 터널 위는 길이 없는 셈 친다 */
function freeOf(t: Terrain, x: number, z: number, gap: number): boolean {
  if (t.lotAt(x, z, 1)) return false;
  const j = t.junction(z);
  const inside = j ? depthIn(j, z) : -1;
  if (j?.kind === 'tunnel' && inside > 20) return true;
  return !t.road.nearest(x, z, j?.kind === 'rest' && inside > -18 ? LOT_EDGE + 6 : gap);
}

export function plantAt(t: Terrain, gx: number, gz: number): Plant | null {
  const r = (salt: number) => hash(t.seed, gx, gz, 70 + salt);
  const roll = r(0);
  const x = (gx + 0.1 + r(1) * 0.8) * PLANT_CELL_SIZE;
  const z = (gz + 0.1 + r(2) * 0.8) * PLANT_CELL_SIZE;
  const treeChance = 0.018 + t.forest(x, z) * 0.5;
  if (roll > treeChance + 0.1) return null;
  if (!freeOf(t, x, z, FLAT_HALF + 3)) return null;
  const y = t.height(x, z);
  if (y < 2.5) return null;
  const grade = Math.hypot(t.height(x + 2, z) - y, t.height(x, z + 2) - y) / 2;
  const size = r(3);
  const base = { x, z, rot: r(4) * Math.PI * 2, tint: lerp(0.75, 1.2, r(5)) };
  if (roll < treeChance) {
    if (grade > 0.75 || y < 4) return null;
    const pick = r(6);
    // 숲 안쪽은 곧은 소나무, 트인 곳은 휜 해송과 참나무가 많다
    const open = 1 - t.forest(x, z);
    const kind: TreeKind = pick < 0.12 ? 'cypress' : pick < 0.14 + open * 0.16 ? 'oak' : pick < 0.62 - open * 0.15 ? 'pine_b' : 'pine';
    const [lo, hi] = kind === 'cypress' ? [0.7, 1.15] : kind === 'oak' ? [0.75, 1.3] : [0.65, 1.25];
    const s = lerp(lo, hi, size ** 1.5);
    return { ...base, kind, y: y - grade * 0.3 * s - 0.05, sx: s, sy: s * lerp(0.88, 1.15, r(8)), sz: s };
  }
  if (grade > 0.8 || r(6) < 0.3) {
    const s = lerp(0.3, 1.7, size ** 3);
    const kind = ROCKS[Math.min(ROCKS.length - 1, Math.floor(r(7) * ROCKS.length))]!;
    return { ...base, kind, y: y - s * (0.12 + Math.min(grade, 1.5) * 0.4), sx: s, sy: s * lerp(0.85, 1.1, r(8)), sz: s };
  }
  if (grade >= 0.7) return null;
  const s = lerp(0.55, 1.35, size);
  return { ...base, kind: r(7) < 0.55 ? 'bush' : 'bush_b', y: y - 0.04 - grade * 0.35 * s, sx: s, sy: s * clamp(0.75 + r(8) * 0.4, 0, 1.1), sz: s };
}

/** 절벽 조각이 하나 들어갈 수 있는 칸 */
export const CLIFF_CELL = 16;

export interface Cliff extends Placed<CliffKind> {
  /** 뒤로 누운 각도. 비탈에 기대어 놓는다 */
  lean: number;
}

/**
 * 모형 뒤쪽의 열린 가장자리(assets/blender/nature.py export 가 출력한다)와 너비의 절반, 높이, 앞으로 나온 정도.
 * 이 점들이 모두 땅속에 있어야 속이 빈 것이 보이지 않는다.
 */
export const CLIFF_SHAPE: Record<CliffKind, { half: number; high: number; out: number; rim: readonly (readonly [number, number, number])[] }> = {
  cliff_a: { half: 5.1, high: 6.9, out: 2.3, rim: [[-0.45, 6.87, -2.55], [-4.03, 4.07, -2.53], [2.27, 6.58, -2.46], [-2.56, 5.86, -2.55], [3.37, 5.7, -2.46], [3.84, 4.41, -2.55], [0.9, 6.78, -2.54], [-4.88, 1.94, -2.51], [4.67, 2.12, -2.55], [5.15, -0.35, -2.55], [-4.79, -0.4, -2.46]] },
  cliff_b: { half: 6.7, high: 5.3, out: 2.1, rim: [[-0.94, 5.25, -2.49], [3.93, 4.33, -2.49], [-5.1, 3.8, -2.49], [6.23, 2.7, -2.49], [1.62, 4.91, -2.49], [-3.22, 5.02, -2.49], [-6.46, 1.95, -2.49], [5.31, 3.58, -2.49], [-5.75, 2.86, -2.49], [6.34, -0.09, -2.49], [-6.8, -0.24, -2.48]] },
  cliff_c: { half: 3.5, high: 9.3, out: 2.1, rim: [[-0.31, 9.25, -2.5], [3.36, 2.95, -2.5], [-3.16, 4.73, -2.5], [2.17, 6.56, -2.49], [-2.24, 7.16, -2.49], [2.86, 4.87, -2.49], [1.1, 8.18, -2.49], [-1.8, 8.78, -2.49], [-3.44, 2.31, -2.49], [3.23, -0.09, -2.49], [-3.11, -0.36, -2.5]] },
};

/** 모형 안의 점이 놓인 자리. 앞(+Z)이 비탈 아래를 본다 */
export function cliffPoint(c: Cliff, [px, py, pz]: readonly [number, number, number]): [number, number, number] {
  const u = px * c.sx;
  const v = (py * Math.cos(c.lean) + pz * Math.sin(c.lean)) * c.sy;
  const w = (pz * Math.cos(c.lean) - py * Math.sin(c.lean)) * c.sz;
  return [c.x + Math.cos(c.rot) * u + Math.sin(c.rot) * w, c.y + v, c.z - Math.sin(c.rot) * u + Math.cos(c.rot) * w];
}

export function cliffAt(t: Terrain, gx: number, gz: number): Cliff | null {
  const r = (salt: number) => hash(t.seed, gx, gz, 130 + salt);
  const x = (gx + 0.15 + r(1) * 0.7) * CLIFF_CELL;
  const z = (gz + 0.15 + r(2) * 0.7) * CLIFF_CELL;
  const e = 3;
  const dx = (t.height(x + e, z) - t.height(x - e, z)) / (2 * e);
  const dz = (t.height(x, z + e) - t.height(x, z - e)) / (2 * e);
  const grade = Math.hypot(dx, dz);
  if (grade < 0.8 || r(0) > 0.85) return null;
  const y = t.height(x, z);
  if (y < 3) return null;
  const s = lerp(0.75, 1.45, r(3));
  const kind: CliffKind = grade > 1.6 && r(4) < 0.5 ? 'cliff_c' : r(4) < 0.6 ? 'cliff_a' : 'cliff_b';
  const shape = CLIFF_SHAPE[kind];
  const c: Cliff = {
    kind, x, z, y: y - 1.2 * s, rot: Math.atan2(-dx, -dz) + (r(5) - 0.5) * 0.4, lean: clamp(Math.PI / 2 - Math.atan(grade) - 0.12, 0.05, 0.75),
    sx: s, sy: s * lerp(0.9, 1.1, r(6)), sz: s, tint: lerp(0.85, 1.12, r(7)),
  };
  // 길과 갓길 시설에는 닿지 않는다
  for (const px of [-1, 0, 1]) {
    const [ax, , az] = cliffPoint(c, [px * shape.half, 0, shape.out]);
    if (!freeOf(t, ax, az, FLAT_HALF + 1)) return null;
  }
  const j = t.junction(c.z);
  if (j?.kind === 'tunnel' && Math.abs(depthIn(j, c.z)) < 16 && t.road.nearest(c.x, c.z, FLAT_HALF + 12)) return null; // 터널 입구 위
  // 뒤쪽 가장자리가 전부 땅에 묻힐 때까지 내린다. 너무 많이 내려야 하면 놓지 않는다
  let sink = 0;
  for (const p of shape.rim) {
    const [ax, ay, az] = cliffPoint(c, p);
    sink = Math.max(sink, ay + 0.25 - t.height(ax, az));
  }
  if (sink > shape.high * s * 0.45) return null;
  c.y -= sink;
  const [fx, fy, fz] = cliffPoint(c, [0, shape.high * 0.45, shape.out * 0.6]);
  return fy - t.height(fx, fz) > 0.5 ? c : null; // 다 묻혀 버리면 그릴 필요가 없다
}
