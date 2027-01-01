import { clamp, lerp, smoothstep } from '../../core/math';
import { hash, noise2 } from '../../core/random';
import { RAIL_D, SEGMENT, bankOf } from './road';
import { FIXTURES, beside, fixturesAt, polePair, type FixtureKind } from './roadside';
import { SEA_LIMIT, type Terrain } from './terrain';

/**
 * 청크 하나의 내용물. 오직 (시드, cx, cz, lod) 로만 정해진다.
 * 좌표는 청크 모서리 기준이라 아무리 먼 곳이어도 작은 숫자다.
 */
export const CHUNK = 256;
/** lod 별 한 변의 칸 수. 0이 가장 세밀하다 */
export const LOD_CELLS = [64, 32, 16, 8] as const;
const LOD_DROP = [0.12, 0.35, 0.9, 2] as const;
const SKIRT = [1.5, 4, 9, 18] as const;
/** 길이 있는 청크는 멀어도 이 정도는 세밀하게 만들어 길이 땅에 묻히지 않게 한다 */
const ROAD_LOD = 1;
const PLANT_CELL = 8;

export const PROPS = ['pine', 'cypress', 'bush', 'rock', 'rail', 'rail_a', 'rail_b', 'wire', ...FIXTURES] as const;
export type PropKind = (typeof PROPS)[number];
export interface Instances {
  matrices: Float32Array; // 개당 16
  tints: Float32Array; // 개당 3
  /** 부서질 수 있는 것의 청크 안 번호(나무는 칸 번호, 길가 시설은 roadside 의 code). 나머지는 빈 배열 */
  cells: Uint16Array;
}
export interface RoadStrip {
  positions: Float32Array;
  normals: Float32Array;
  lane: Float32Array; // (좌우 거리, 차선 무늬 거리)
  index: Uint16Array;
}
export interface ChunkData {
  cx: number;
  cz: number;
  lod: number;
  /** 실제로 쓴 세밀함 */
  detail: number;
  ground: { positions: Float32Array; normals: Float32Array; colors: Float32Array } | null;
  road: RoadStrip | null;
  props: Partial<Record<PropKind, Instances>>;
}

class InstanceList {
  readonly m: number[] = [];
  readonly c: number[] = [];
  readonly cells: number[] = [];
  /** 세로축 회전과 크기 */
  add(x: number, y: number, z: number, rot: number, sx: number, sy: number, sz: number, tint: number): void {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    this.m.push(c * sx, 0, -s * sx, 0, 0, sy, 0, 0, s * sz, 0, c * sz, 0, x, y, z, 1);
    this.c.push(tint, tint, tint);
  }
  /** a 에서 b 로 향하는 길쭉한 조각 (모델 길이 1, +Z 방향) */
  addSpan(ax: number, ay: number, az: number, bx: number, by: number, bz: number): void {
    const dx = bx - ax;
    const dz = bz - az;
    const flat = Math.hypot(dx, dz);
    this.m.push(dz / flat, 0, -dx / flat, 0, 0, 1, 0, 0, dx, by - ay, dz, 0, ax, ay, az, 1);
    this.c.push(1, 1, 1);
  }
  pack(): Instances {
    return { matrices: new Float32Array(this.m), tints: new Float32Array(this.c), cells: new Uint16Array(this.cells) };
  }
}

export function generateChunk(t: Terrain, cx: number, cz: number, lod: number): ChunkData {
  const x0 = cx * CHUNK;
  const z0 = cz * CHUNK;
  const out: ChunkData = { cx, cz, lod, detail: lod, ground: null, road: null, props: {} };

  // 먼바다는 비어 있다
  let roadMin = Infinity;
  for (let i = 0; i <= 8; i++) roadMin = Math.min(roadMin, t.road.xAt(z0 + (i * CHUNK) / 8));
  if (x0 + CHUNK < roadMin - SEA_LIMIT) return out;

  const lists = new Map<PropKind, InstanceList>();
  const list = (kind: PropKind) => {
    let l = lists.get(kind);
    if (!l) lists.set(kind, (l = new InstanceList()));
    return l;
  };

  out.road = buildRoad(t, x0, z0, lod, list);
  if (out.road) out.detail = Math.min(lod, ROAD_LOD);
  out.ground = buildGround(t, x0, z0, out.detail);
  if (lod < 3) plant(t, x0, z0, lod, list);
  for (const kind of PROPS) {
    const l = lists.get(kind);
    if (l) out.props[kind] = l.pack();
  }
  return out;
}

function buildGround(t: Terrain, x0: number, z0: number, detail: number): ChunkData['ground'] {
  const n = LOD_CELLS[detail]!;
  const step = CHUNK / n;
  const drop = LOD_DROP[detail]!;
  // 법선을 청크 경계에서도 똑같이 계산하려고 한 칸씩 더 구한다
  const w = n + 3;
  const h = new Float64Array(w * w);
  let top = -Infinity;
  for (let j = 0; j < w; j++) {
    for (let i = 0; i < w; i++) {
      const v = t.height(x0 + (i - 1) * step, z0 + (j - 1) * step, drop);
      h[j * w + i] = v;
      if (v > top) top = v;
    }
  }
  if (top < -2.5) return null;

  const side = n + 1;
  const count = side * side + side * 4;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      const at = (j + 1) * w + i + 1;
      const y = h[at]!;
      const gx = (h[at + 1]! - h[at - 1]!) / (2 * step);
      const gz = (h[at + w]! - h[at - w]!) / (2 * step);
      const len = Math.sqrt(gx * gx + gz * gz + 1);
      const v = (j * side + i) * 3;
      positions[v] = i * step;
      positions[v + 1] = y;
      positions[v + 2] = j * step;
      normals[v] = -gx / len;
      normals[v + 1] = 1 / len;
      normals[v + 2] = -gz / len;
      paint(colors, v, t, x0 + i * step, z0 + j * step, y, 1 / len);
    }
  }
  // 치마: 세밀함이 다른 이웃 청크 사이의 틈을 가린다
  let k = side * side;
  for (let e = 0; e < 4; e++) {
    for (let i = 0; i < side; i++, k++) {
      const src = skirtSource(e, i, side) * 3;
      for (let a = 0; a < 3; a++) {
        positions[k * 3 + a] = positions[src + a]!;
        normals[k * 3 + a] = normals[src + a]!;
        colors[k * 3 + a] = colors[src + a]!;
      }
      positions[k * 3 + 1]! -= SKIRT[detail]!;
    }
  }
  return { positions, normals, colors };
}

/** 가장자리 e(앞, 뒤, 왼, 오른)의 i 번째 정점 번호 */
function skirtSource(e: number, i: number, side: number): number {
  if (e === 0) return i;
  if (e === 1) return (side - 1) * side + i;
  if (e === 2) return i * side;
  return i * side + side - 1;
}

/** 땅의 삼각형 번호. 같은 세밀함이면 모든 청크가 똑같아서 한 번만 만든다 */
export function groundIndex(detail: number): Uint16Array {
  const n = LOD_CELLS[detail]!;
  const side = n + 1;
  const idx: number[] = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * side + i;
      idx.push(a, a + side, a + 1, a + 1, a + side, a + side + 1);
    }
  }
  for (let e = 0; e < 4; e++) {
    for (let i = 0; i < n; i++) {
      const a = skirtSource(e, i, side);
      const b = skirtSource(e, i + 1, side);
      const c = side * side + e * side + i;
      if (e === 0 || e === 3) idx.push(a, b, c, b, c + 1, c);
      else idx.push(a, c, b, b, c, c + 1);
    }
  }
  return new Uint16Array(idx);
}

const GRASS = [0.2, 0.17, 0.06];
const MEADOW = [0.095, 0.125, 0.038];
const WOODS = [0.055, 0.075, 0.03];
const ROCK = [0.235, 0.155, 0.115];
const SAND = [0.5, 0.36, 0.24];
const GRAVEL = [0.2, 0.155, 0.125];

/** 풀이 자라는 땅의 색. 풀잎도 같은 색을 써서 땅과 어우러진다 */
export function groundTint(out: Float32Array, v: number, t: Terrain, x: number, z: number): void {
  const dry = noise2(t.seed, x / 90, z / 90, 61);
  const woods = t.forest(x, z) * 0.75;
  for (let a = 0; a < 3; a++) out[v + a] = lerp(lerp(MEADOW[a]!, GRASS[a]!, dry), WOODS[a]!, woods);
}

function paint(out: Float32Array, v: number, t: Terrain, x: number, z: number, y: number, up: number): void {
  groundTint(out, v, t, x, z);
  const rock = 1 - smoothstep(0.68, 0.84, up + (noise2(t.seed, x / 23, z / 23, 62) - 0.5) * 0.12);
  const sand = (1 - smoothstep(2, 5, y)) * smoothstep(0.7, 0.9, up);
  const hit = t.road.nearest(x, z, 13);
  const gravel = hit ? 1 - smoothstep(6.5, 11, Math.abs(hit.d)) : 0;
  for (let a = 0; a < 3; a++) {
    let c = out[v + a]!;
    c = lerp(c, SAND[a]!, sand);
    c = lerp(c, ROCK[a]!, rock);
    c = lerp(c, GRAVEL[a]!, gravel);
    out[v + a] = y < 0.6 ? c * 0.55 : c; // 젖은 땅
  }
}

/** 길의 좌우 단면: [중심에서 거리, 높이 차이] 양 끝은 땅속으로 내린다 */
const SECTION = [[-6.5, -0.7], [-6.1, 0], [0, 0], [6.1, 0], [6.5, -0.7]] as const;

function buildRoad(t: Terrain, x0: number, z0: number, lod: number, list: (k: PropKind) => InstanceList): RoadStrip | null {
  const pos: number[] = [];
  const nor: number[] = [];
  const lane: number[] = [];
  const idx: number[] = [];
  const seg = t.road.segment(Math.floor(z0 / SEGMENT));
  const segs = [seg];
  if ((seg.index + 1) * SEGMENT < z0 + CHUNK) segs.push(t.road.segment(seg.index + 1));
  const W = SECTION.length;

  for (const r of segs) {
    for (let i = 0; i < r.count - 1; i++) {
      // 조각은 시작점이 들어 있는 청크 하나만 맡는다
      if (r.z[i]! < z0 || r.z[i]! >= z0 + CHUNK || r.x[i]! < x0 || r.x[i]! >= x0 + CHUNK) continue;
      const base = pos.length / 3;
      for (let e = 0; e < 2; e++) {
        const p = i + e;
        const h = r.heading[p]!;
        const lx = Math.cos(h);
        const lz = -Math.sin(h);
        const bank = bankOf(r.curvature[p]!);
        for (const [d, dy] of SECTION) {
          pos.push(r.x[p]! + lx * d - x0, r.y[p]! - bank * d + dy, r.z[p]! + lz * d - z0);
          const len = Math.hypot(bank, 1);
          nor.push((bank * lx) / len, 1 / len, (bank * lz) / len);
          lane.push(d, r.s[p]!);
        }
      }
      for (let a = 0; a < W - 1; a++) {
        const q = base + a;
        idx.push(q, q + W, q + 1, q + 1, q + W, q + W + 1);
      }
      if (lod < 2) {
        const edge = (p: number) => {
          const e = beside(r, p, RAIL_D);
          return [e.x - x0, e.y, e.z - z0] as const;
        };
        if (t.road.hasRail(r, i)) {
          list('rail').addSpan(...edge(i), ...edge(i + 1));
          // 가드레일이 끊기는 곳은 둥글게 말린 끝으로 마감한다
          if (!t.road.hasRail(r, i - 1)) list('rail_a').add(...edge(i), r.heading[i]!, 1, 1, 1, 1);
          if (!t.road.hasRail(r, i + 1)) list('rail_b').add(...edge(i + 1), r.heading[i + 1]!, 1, 1, 1, 1);
        }
        for (const f of fixturesAt(t, r, i)) {
          if (lod > 0 && SMALL.has(f.kind)) continue;
          const l = list(f.kind);
          l.add(f.x - x0, f.y, f.z - z0, f.rot, 1, 1, 1, 1);
          l.cells.push(f.code);
        }
        const pair = polePair(t, r, i);
        if (pair?.to) {
          const { from: a, to: b } = pair;
          // 애자가 기둥 중심보다 살짝 뒤에 있다
          const len = Math.hypot(b.x - a.x, b.z - a.z) / 0.135;
          const ux = (b.x - a.x) / len;
          const uz = (b.z - a.z) / len;
          list('wire').addSpan(a.x - ux - x0, a.y, a.z - uz - z0, b.x - ux - x0, b.y, b.z - uz - z0);
        }
      }
    }
  }
  if (!idx.length) return null;
  return {
    positions: new Float32Array(pos), normals: new Float32Array(nor),
    lane: new Float32Array(lane), index: new Uint16Array(idx),
  };
}

/** 멀리서는 안 보여서 그리지 않는 것 */
const SMALL = new Set<FixtureKind>(['sign_left', 'sign_right', 'sign_rock', 'chev_left', 'chev_right']);

/** 나무나 바위가 하나 들어갈 수 있는 칸의 크기 */
export const PLANT_CELL_SIZE = PLANT_CELL;

/** 땅에 놓인 것 하나 */
export interface Placed {
  kind: PropKind;
  x: number;
  y: number;
  z: number;
  rot: number;
  sx: number;
  sy: number;
  sz: number;
  tint: number;
}
export interface Plant extends Placed {
  kind: 'pine' | 'cypress' | 'bush' | 'rock';
}

/** 칸 하나에 난 것. 화면과 충돌 계산이 같이 써서 보이는 것과 부딪히는 것이 늘 같다 */
export function plantAt(t: Terrain, gx: number, gz: number): Plant | null {
  const r = (salt: number) => hash(t.seed, gx, gz, 70 + salt);
  const roll = r(0);
  const x = (gx + 0.1 + r(1) * 0.8) * PLANT_CELL;
  const z = (gz + 0.1 + r(2) * 0.8) * PLANT_CELL;
  const treeChance = 0.018 + t.forest(x, z) * 0.5;
  if (roll > treeChance + 0.1) return null;
  if (t.road.nearest(x, z, 15)) return null;
  const y = t.height(x, z);
  if (y < 2.5) return null;
  const grade = Math.hypot(t.height(x + 2, z) - y, t.height(x, z + 2) - y) / 2;
  const size = r(3);
  const base = { x, z, rot: r(4) * Math.PI * 2, tint: lerp(0.75, 1.2, r(5)) };
  if (roll < treeChance) {
    if (grade > 0.75 || y < 4) return null;
    const sink = grade * 0.5 + 0.1;
    if (r(6) < 0.14) {
      const s = lerp(0.8, 1.35, size);
      return { ...base, kind: 'cypress', y: y - sink, sx: s, sy: s * lerp(0.9, 1.25, r(8)), sz: s };
    }
    const s = lerp(0.65, 1.3, size * size);
    return { ...base, kind: 'pine', y: y - sink, sx: s, sy: s * lerp(0.85, 1.15, r(8)), sz: s };
  }
  if (grade > 0.8 || r(6) < 0.25) {
    const s = lerp(0.3, 1.7, size ** 3);
    return { ...base, kind: 'rock', y: y - s * 0.25, sx: s * 1.3, sy: s * 0.9, sz: s };
  }
  if (grade >= 0.7) return null;
  const s = lerp(0.5, 1.3, size);
  return { ...base, kind: 'bush', y: y - 0.1, sx: s, sy: s * clamp(0.6 + r(8) * 0.4, 0, 1), sz: s };
}

function plant(t: Terrain, x0: number, z0: number, lod: number, list: (k: PropKind) => InstanceList): void {
  const n = CHUNK / PLANT_CELL;
  const gx0 = x0 / PLANT_CELL;
  const gz0 = z0 / PLANT_CELL;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      if (lod === 2 && hash(t.seed, gx0 + i, gz0 + j, 77) > 0.55) continue; // 먼 숲은 솎아 낸다
      const p = plantAt(t, gx0 + i, gz0 + j);
      if (!p || (lod > 0 && (p.kind === 'bush' || p.kind === 'rock'))) continue;
      const l = list(p.kind);
      l.add(p.x - x0, p.y, p.z - z0, p.rot, p.sx, p.sy, p.sz, p.tint);
      l.cells.push(j * n + i);
    }
  }
}
