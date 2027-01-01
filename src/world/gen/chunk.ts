import { clamp, lerp, smoothstep } from '../../core/math';
import { hash, noise2 } from '../../core/random';
import { SEGMENT, bankOf } from './road';
import { FIXTURES, beside, fixturesAt, polePair, type FixtureKind } from './roadside';
import { BUSHES, CLIFFS, CLIFF_CELL, PLANT_CELL_SIZE, ROCKS, TREES, cliffAt, isTree, plantAt } from './plants';
import { BORE_LENGTH, daylight, depthIn } from './sites';
import { FLAT_HALF, LOT_EDGE, PAVED_HALF, RAIL_D, SHOULDER } from './width';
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

/** 차와의 거리에 따라 하나씩 세밀함을 고르는 것들 (scatter.ts) */
export const SCATTER = [...TREES, ...BUSHES, ...ROCKS, ...CLIFFS] as const;
export type ScatterKind = (typeof SCATTER)[number];
export const PROPS = [...SCATTER, 'forest', 'rail', 'rail_a', 'rail_b', 'wire', ...FIXTURES] as const;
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
  /** 터널 안에서만 있다: (어두운 정도, 터널 조각 번호) */
  cover: Float32Array | null;
  index: Uint16Array;
}
export interface ChunkData {
  cx: number;
  cz: number;
  lod: number;
  /** 실제로 쓴 세밀함 */
  detail: number;
  ground: {
    positions: Float32Array;
    normals: Float32Array;
    colors: Float32Array;
    /** 터널이 지나는 청크에만 있다: 길에서 좌우 거리, 기울기까지 친 길바닥보다 높은 정도. 터널 속을 비울 때 쓴다 */
    bore: Float32Array | null;
  } | null;
  road: RoadStrip | null;
  props: Partial<Record<PropKind, Instances>>;
}

class InstanceList {
  readonly m: number[] = [];
  readonly c: number[] = [];
  readonly cells: number[] = [];
  /** 세로축 회전, 뒤로 누운 각도, 크기 */
  add(x: number, y: number, z: number, rot: number, sx: number, sy: number, sz: number, tint: number, lean = 0): void {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const u = Math.cos(lean);
    const v = Math.sin(lean);
    this.m.push(c * sx, 0, -s * sx, 0, -s * v * sz, u * sy, -c * v * sz, 0, s * u * sz, v * sy, c * u * sz, 0, x, y, z, 1);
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
  const middle = t.junction(z0 + CHUNK / 2) ?? t.junction(z0) ?? t.junction(z0 + CHUNK);
  const tunnel = middle?.kind === 'tunnel' && depthIn(middle, clamp(middle.z, z0, z0 + CHUNK)) > 0 && t.road.nearest(x0 + CHUNK / 2, clamp(middle.z, z0, z0 + CHUNK), CHUNK) !== null;
  const FAR = 36; // 터널 구멍과 상관없는 먼 곳
  const bore = tunnel ? new Float32Array(count * 2) : null;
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
      if (bore) {
        const hit = t.road.nearest(x0 + i * step, z0 + j * step, FAR);
        bore[(v / 3) * 2] = hit ? hit.d : FAR;
        // 커브에서 기운 만큼을 빼야 터널 앞뒤 길가의 땅까지 지워지지 않는다
        bore[(v / 3) * 2 + 1] = hit ? y - hit.y + bankOf(hit.curvature) * clamp(hit.d, -FLAT_HALF, FLAT_HALF) : FAR;
      }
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
      if (bore) {
        bore[k * 2] = bore[(src / 3) * 2]!;
        bore[k * 2 + 1] = bore[(src / 3) * 2 + 1]! - SKIRT[detail]!;
      }
    }
  }
  return { positions, normals, colors, bore };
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
  const hit = t.road.nearest(x, z, SHOULDER + 6);
  const j = t.junction(z);
  const inside = j ? depthIn(j, z) : -1;
  let gravel = hit && !(inside > 3 && j!.kind !== 'rest') ? 1 - smoothstep(SHOULDER, SHOULDER + 4.5, Math.abs(hit.d)) : 0;
  if (j?.kind === 'rest' && inside > -14) {
    const d = t.road.nearest(x, z, LOT_EDGE + 8)?.d ?? 1;
    if (d < 0) gravel = Math.max(gravel, (1 - smoothstep(LOT_EDGE, LOT_EDGE + 6, -d)) * smoothstep(-14, -4, inside));
  }
  for (let a = 0; a < 3; a++) {
    let c = out[v + a]!;
    c = lerp(c, SAND[a]!, sand);
    c = lerp(c, ROCK[a]!, rock);
    c = lerp(c, GRAVEL[a]!, gravel);
    out[v + a] = y < 0.6 ? c * 0.55 : c; // 젖은 땅
  }
}

/** 길의 좌우 단면: [중심에서 거리, 높이 차이] 양 끝은 땅속으로 내린다 */
const SECTION = [
  [-SHOULDER, -0.7], [-PAVED_HALF, 0], [-PAVED_HALF / 2, 0], [0, 0], [PAVED_HALF / 2, 0], [PAVED_HALF, 0], [SHOULDER, -0.7],
] as const;

function buildRoad(t: Terrain, x0: number, z0: number, lod: number, list: (k: PropKind) => InstanceList): RoadStrip | null {
  const pos: number[] = [];
  const nor: number[] = [];
  const lane: number[] = [];
  const cover: number[] = [];
  let covered = false;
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
        const j = t.junction(r.z[p]!);
        const inside = j?.kind === 'tunnel' ? depthIn(j, r.z[p]!) : -1;
        if (inside > 0) covered = true;
        const dark = inside > 0 ? 1 - daylight(inside) : 0;
        const phase = j ? (r.z[p]! - j.z + j.half) / BORE_LENGTH : 0;
        for (const [d, dy] of SECTION) {
          pos.push(r.x[p]! + lx * d - x0, r.y[p]! - bank * d + dy, r.z[p]! + lz * d - z0);
          const len = Math.hypot(bank, 1);
          nor.push((bank * lx) / len, 1 / len, (bank * lz) / len);
          lane.push(d, r.s[p]!);
          cover.push(dark, phase);
        }
      }
      for (let a = 0; a < W - 1; a++) {
        const q = base + a;
        idx.push(q, q + W, q + 1, q + 1, q + W, q + W + 1);
      }
      if (lod < 2) {
        const edge = (p: number, side = -1) => {
          const e = beside(r, p, side * RAIL_D);
          return [e.x - x0, e.y, e.z - z0] as const;
        };
        // 언덕 쪽은 거꾸로 이어서 앞면이 길을 보게 한다
        if (t.walled && t.road.hasRail(r, i, 1)) list('rail').addSpan(...edge(i + 1, 1), ...edge(i, 1));
        if (t.road.hasRail(r, i)) {
          list('rail').addSpan(...edge(i), ...edge(i + 1));
          // 가드레일이 끊기는 곳은 둥글게 말린 끝으로 마감한다
          const open = !t.walled; // 레이스 맵에서는 늘 벽이나 난간에 닿아 끝난다
          if (open && !t.road.hasRail(r, i - 1)) list('rail_a').add(...edge(i), r.heading[i]!, 1, 1, 1, 1);
          if (open && !t.road.hasRail(r, i + 1)) list('rail_b').add(...edge(i + 1), r.heading[i + 1]!, 1, 1, 1, 1);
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
    lane: new Float32Array(lane), cover: covered ? new Float32Array(cover) : null, index: new Uint16Array(idx),
  };
}

/** 멀리서는 안 보여서 그리지 않는 것 */
const SMALL = new Set<FixtureKind>(['sign_left', 'sign_right', 'sign_rock', 'chev_left', 'chev_right']);

/** 먼 숲은 나무마다 그림 한 장으로 그린다. 색의 둘째 칸에 나무 종류를 적는다 */
function plant(t: Terrain, x0: number, z0: number, lod: number, list: (k: PropKind) => InstanceList): void {
  const n = CHUNK / PLANT_CELL_SIZE;
  const gx0 = x0 / PLANT_CELL_SIZE;
  const gz0 = z0 / PLANT_CELL_SIZE;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      if (lod === 2 && hash(t.seed, gx0 + i, gz0 + j, 77) > 0.55) continue; // 아주 먼 숲은 솎아 낸다
      const p = plantAt(t, gx0 + i, gz0 + j);
      if (!p || (lod > 0 && !isTree(p.kind))) continue;
      const l = list(lod > 0 ? 'forest' : p.kind);
      l.add(p.x - x0, p.y, p.z - z0, p.rot, p.sx, p.sy, p.sz, p.tint);
      if (lod > 0) l.c[l.c.length - 2] = (TREES as readonly string[]).indexOf(p.kind);
      l.cells.push(j * n + i);
    }
  }
  if (lod > 1) return;
  const m = CHUNK / CLIFF_CELL;
  for (let j = 0; j < m; j++) {
    for (let i = 0; i < m; i++) {
      const c = cliffAt(t, x0 / CLIFF_CELL + i, z0 / CLIFF_CELL + j);
      if (c) list(c.kind).add(c.x - x0, c.y, c.z - z0, c.rot, c.sx, c.sy, c.sz, c.tint, c.lean);
    }
  }
}
