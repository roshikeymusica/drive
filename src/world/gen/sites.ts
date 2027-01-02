import { lerp, smoothstep } from '../../core/math';
import { hash, noise2 } from '../../core/random';
import { SEGMENT, borderAt } from './segments';
import type { Terrain } from './terrain';
import { FLAT_HALF } from './width';

/**
 * 터널, 다리, 휴게소, 집, 등대의 자리. 시드와 구간 번호만으로 정해진다.
 *
 * 구간과 구간이 만나는 곳은 길이 늘 180m 쯤 곧다. 거기에 터널, 다리, 휴게소를 번갈아 놓고
 * (세 구간마다 셋 다 한 번씩), 집과 등대는 구간 중간의 평평한 땅을 찾아 놓는다.
 */
export const JUNCTIONS = ['tunnel', 'bridge', 'rest'] as const;
export type JunctionKind = (typeof JUNCTIONS)[number];
export interface Junction {
  kind: JunctionKind;
  /** 가운데의 z 와 길이의 절반 */
  z: number;
  half: number;
}
export const HALF: Record<JunctionKind, number> = { tunnel: 76, bridge: 50, rest: 34 };
const CENTER = 30; // 곧은 부분의 가운데가 구간 경계보다 이만큼 앞이다
/** 이보다 멀면 아무 영향이 없다 */
const REACH = 190;


export function junctionAt(seed: number, k: number): Junction | null {
  if (k === 0) return null; // 출발점
  const block = Math.floor((k - 1) / 3);
  const at = k - 1 - block * 3;
  const order = [0, 1, 2];
  const a = Math.floor(hash(seed, block, 0, 201) * 3);
  const first = order.splice(a, 1)[0]!;
  const second = order.splice(hash(seed, block, 1, 201) < 0.5 ? 0 : 1, 1)[0]!;
  const kind = JUNCTIONS[[first, second, order[0]!][at]!]!;
  return { kind, z: borderAt(seed, k) + CENTER, half: HALF[kind] };
}

/** 그 z 근처의 터널, 다리, 휴게소 */
export function junctionNear(seed: number, z: number): Junction | null {
  const k = Math.round((z - CENTER) / SEGMENT);
  const j = junctionAt(seed, k);
  return j && Math.abs(z - j.z) <= REACH ? j : null;
}

/** 안으로 들어온 깊이(m). 밖이면 음수 */
export const depthIn = (j: Junction, z: number): number => j.half - Math.abs(z - j.z);

/** 둘 중 큰 것. 차이가 k 안쪽이면 부드럽게 이어진다 */
export const smax = (a: number, b: number, k: number): number => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + h * h * k * 0.25;
};

/** 터널이 뚫고 지나갈 산줄기를 세우고, 다리 밑으로는 바닷물이 드는 골짜기를 판다 */
export function carve(seed: number, j: Junction, x: number, z: number, q: number, y: number, h: number): number {
  const a = Math.abs(z - j.z);
  if (j.kind === 'tunnel') {
    const along = 1 - smoothstep(62, 124, a + (noise2(seed, x / 31, z / 31, 211) - 0.5) * 14);
    const across = 1 - smoothstep(30, 105, -q);
    const k = along * across;
    if (k <= 0) return h;
    const crest = 28 + 16 * noise2(seed, x / 75, z / 75, 212) + 3 * noise2(seed, x / 13, z / 13, 213);
    return smax(h, lerp(-26, y + crest, Math.sqrt(k)), 9);
  }
  if (j.kind === 'bridge') {
    const v = 1 - smoothstep(24, 55, a + (noise2(seed, x / 19, z / 19, 214) - 0.5) * 9);
    if (v <= 0) return h;
    const bed = -7 + 1.5 * noise2(seed, x / 14, z / 14, 215);
    return lerp(h, Math.min(h, lerp(bed, h, smoothstep(20, 126, q))), v);
  }
  return h;
}

export const HOUSES = ['house_a', 'house_b', 'house_c'] as const;
export const STRUCTURES = ['bore', 'portal', 'deck', 'arch', 'rest', 'lighthouse', ...HOUSES] as const;
export type StructureKind = (typeof STRUCTURES)[number];

/** 집이나 등대 하나. 둘레 r 까지 땅을 평평하게 고른다 */
export interface Lot {
  kind: (typeof HOUSES)[number] | 'lighthouse';
  x: number;
  y: number;
  z: number;
  /** 앞(+Z)이 향하는 쪽 */
  rot: number;
  r: number;
}
export const LOT_BLEND = 8;

/** 구간 k 에 있는 집과 등대 */
export function lotsAt(t: Terrain, k: number): Lot[] {
  const rnd = (i: number, salt: number) => hash(t.seed, k, i, 220 + salt);
  const out: Lot[] = [];
  const tryLot = (kind: Lot['kind'], z: number, d: number, r: number, slope: number): boolean => {
    const road = t.road;
    const s = road.spot(z);
    const x = s.x + Math.cos(s.heading) * d;
    const zz = s.z - Math.sin(s.heading) * d;
    const hit = road.nearest(x, zz, Math.abs(d) + 20);
    if (!hit || Math.abs(hit.d) < r + LOT_BLEND + FLAT_HALF / 2 + 3) return false;
    if (out.some((o) => Math.hypot(o.x - x, o.z - zz) < o.r + r + 7)) return false;
    let lo = Infinity;
    let hi = -Infinity;
    let sum = 0;
    for (let i = 0; i < 9; i++) {
      const a = (i / 8) * Math.PI * 2;
      const e = i === 8 ? 0 : r;
      const h = t.natural(x + Math.sin(a) * e, zz + Math.cos(a) * e);
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
      sum += h / 9;
    }
    if (lo < 3.5 || hi - lo > slope) return false;
    // 집은 길을, 등대의 문은 육지를 본다
    out.push({ kind, x, y: lerp(sum, hi, 0.25), z: zz, rot: s.heading - (Math.sign(d) * Math.PI) / 2 + (rnd(out.length, 9) - 0.5) * 0.24, r });
    return true;
  };

  const base = t.road.border(k);
  /** 구간이 짧거나 길면 그만큼 당기거나 민다 */
  const along = (t.road.border(k + 1) - base) / SEGMENT;
  const center = base + (k === 0 ? lerp(420, 620, rnd(0, 0)) : lerp(650, 1750, rnd(0, 0)) * along);
  const count = 3 + Math.floor(rnd(0, 1) * 3);
  for (let i = 1; i < 26 && out.length < count; i++) {
    const kind = HOUSES[Math.floor(rnd(i, 2) * 3)]!;
    const side = rnd(i, 3) < 0.62 ? 1 : -1;
    tryLot(kind, center + (rnd(i, 4) - 0.5) * 190, side * lerp(30, side > 0 ? 56 : 48, rnd(i, 5)), 9, 6.5);
  }
  if (rnd(0, 6) < 0.62 || k === 0) {
    // 바다로 튀어나온 끝을 찾는다
    for (let i = 30; i < 62; i++) {
      const z = base + lerp(k === 0 ? 800 : 300, 2150, rnd(i, 7)) * along;
      const d = -lerp(40, 111, rnd(i, 8));
      const s = t.road.spot(z);
      const beyond = t.natural(s.x + Math.cos(s.heading) * (d - 34), s.z - Math.sin(s.heading) * (d - 34));
      if (beyond < 1 && tryLot('lighthouse', z, d, 8, 8)) break;
    }
  }
  return out;
}

/** 놓인 모델 하나. 가로(왼쪽), 앞 방향의 바뀐 축을 그대로 적는다(위는 늘 +Y) */
export interface Structure {
  kind: StructureKind;
  x: number;
  y: number;
  z: number;
  left: readonly [number, number, number];
  front: readonly [number, number, number];
  /** 터널 조각: 앞뒤 끝에 드는 바깥 빛. 나머지는 색 배율 */
  light: readonly [number, number, number];
}
export const BORE_LENGTH = 8;
export const DECK_LENGTH = 4;
/** 다리 상판은 양쪽으로 이만큼 더 나가 땅에 얹힌다 */
const DECK_OVER = 2;

/** 터널 안으로 드는 바깥 빛 */
export const daylight = (depth: number): number => (depth <= 0 ? 1 : Math.exp(-depth / 9));

/** 구간 k 가 맡은 모든 구조물 */
export function structuresAt(t: Terrain, k: number): Structure[] {
  const out: Structure[] = [];
  const put = (kind: StructureKind, x: number, y: number, z: number, rot: number, tint = 1) =>
    out.push({ kind, x, y, z, left: [Math.cos(rot), 0, -Math.sin(rot)], front: [Math.sin(rot), 0, Math.cos(rot)], light: [tint, tint, tint] });
  for (const [i, l] of t.lots(k).entries()) put(l.kind, l.x, l.y, l.z, l.rot, lerp(0.88, 1.05, hash(t.seed, k, i, 240)));

  const j = junctionAt(t.seed, k);
  if (!j) return out;
  const at = (z: number) => t.road.spot(z);
  /** z0 에서 z1 까지 길을 따라 늘인다. 모델 길이는 len */
  const span = (kind: StructureKind, z0: number, z1: number, len: number, light: Structure['light']) => {
    const a = at(z0);
    const b = at(z1);
    const flat = Math.hypot(b.x - a.x, b.z - a.z);
    out.push({
      kind, x: a.x, y: a.y, z: a.z, light,
      left: [(b.z - a.z) / flat, 0, -(b.x - a.x) / flat],
      front: [(b.x - a.x) / len, (b.y - a.y) / len, (b.z - a.z) / len],
    });
  };
  const from = j.z - j.half;
  const to = j.z + j.half;
  if (j.kind === 'tunnel') {
    for (let z = from; z < to; z += BORE_LENGTH) span('bore', z, z + BORE_LENGTH, BORE_LENGTH, [daylight(z - from) + daylight(to - z), daylight(z + BORE_LENGTH - from) + daylight(to - z - BORE_LENGTH), 0]);
    const a = at(from);
    const b = at(to);
    put('portal', a.x, a.y, a.z, a.heading + Math.PI);
    put('portal', b.x, b.y, b.z, b.heading);
  } else if (j.kind === 'bridge') {
    for (let z = from - DECK_OVER; z < to + DECK_OVER; z += DECK_LENGTH) span('deck', z, z + DECK_LENGTH, DECK_LENGTH, [1, 1, 1]);
    // 아치는 가운데가 원점이라 양 끝을 이은 선의 중간에 놓는다
    span('arch', from, to, 2 * j.half, [1, 1, 1]);
    const arch = out[out.length - 1]!;
    [arch.x, arch.y, arch.z] = [arch.x + arch.front[0] * j.half, arch.y + arch.front[1] * j.half, arch.z + arch.front[2] * j.half];
  } else {
    span('rest', from, to, 2 * j.half, [1, 1, 1]);
    const rest = out[out.length - 1]!;
    [rest.x, rest.y, rest.z] = [rest.x + rest.front[0] * j.half, rest.y + rest.front[1] * j.half, rest.z + rest.front[2] * j.half];
  }
  return out;
}

/**
 * 차를 막는 네모들: [왼쪽 중심, 앞 중심, 왼쪽 절반, 앞 절반, 높이]. 모델과 같은 좌표.
 * 크기는 assets/blender/structures.py 와 맞춘다 (tests/models.test.ts 가 확인한다).
 */
export const SOLIDS: Partial<Record<StructureKind, readonly (readonly [number, number, number, number, number])[]>> = {
  portal: [[16, -0.5, 2.9, 0.6, 12], [-16, -0.5, 2.9, 0.6, 12]],
  rest: [[-32.9, 12, 4.2, 8, 4], [-17.4, 20, 0.25, 0.25, 6], [-29.4, -20, 1.2, 1.2, 2.5], [-29.4, -28, 1.2, 1.2, 2.5]],
  lighthouse: [[0, 0, 2.7, 2.7, 18]],
  house_a: [[0, 0, 5, 4, 6]],
  house_b: [[0, 0, 4, 3.5, 8]],
  house_c: [[0, 0, 6, 3.6, 4]],
};
