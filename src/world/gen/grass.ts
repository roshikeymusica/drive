import { clamp, lerp, smoothstep } from '../../core/math';
import { hash } from '../../core/random';
import { depthIn } from './sites';
import { FLAT_HALF, LOT_EDGE, SHOULDER } from './width';
import type { WorldGround } from '../worldGround';
import { groundTint } from './chunk';

/** 길가 풀밭 한 칸. 시드와 칸 좌표로만 정해진다. */
export const GRASS_TILE = 32;
const SIDE = 86; // 한 변에 심는 포기 수
const STEP = 4;
/** 포기 하나: x, y, z, 회전, 키, 빨강, 초록, 파랑 */
export const GRASS_STRIDE = 8;

export interface GrassData { tx: number; tz: number; blades: Float32Array; minY: number; maxY: number }

export function generateGrass(g: WorldGround, tx: number, tz: number): GrassData {
  const t = g.terrain;
  const x0 = tx * GRASS_TILE;
  const z0 = tz * GRASS_TILE;
  const n = GRASS_TILE / STEP + 1;
  const tint = new Float32Array(n * n * 3);
  const grow = new Float32Array(n * n);
  let any = false;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = x0 + i * STEP;
      const z = z0 + j * STEP;
      const h = g.landHeight(x, z);
      const grade = Math.hypot(g.landHeight(x + 2, z) - h, g.landHeight(x, z + 2) - h) / 2;
      const k = j * n + i;
      groundTint(tint, k * 3, t, x, z);
      grow[k] = smoothstep(2.5, 6, h) * (1 - smoothstep(0.55, 0.85, grade));
      if (grow[k]! > 0) any = true;
    }
  }
  const out: number[] = [];
  let minY = Infinity;
  let maxY = -Infinity;
  const total = SIDE * SIDE;
  const lots = t.lotAt(x0 + GRASS_TILE / 2, z0 + GRASS_TILE / 2, 24) !== null;
  const nearRoad = any && t.road.nearest(x0 + GRASS_TILE / 2, z0 + GRASS_TILE / 2, 46) !== null;
  for (let m = 0; any && m < total; m++) {
    // 뒤섞인 순서로 심는다. 앞에서부터 일부만 그려도 고르게 성겨진다
    const c = (m * 4001) % total;
    const i = c % SIDE;
    const j = (c - i) / SIDE;
    const r = (salt: number) => hash(t.seed, tx * SIDE + i, tz * SIDE + j, 90 + salt);
    const u = ((i + r(1)) / SIDE) * (n - 1);
    const v = ((j + r(2)) / SIDE) * (n - 1);
    const a = Math.min(Math.floor(u), n - 2);
    const b = Math.min(Math.floor(v), n - 2);
    const fu = u - a;
    const fv = v - b;
    const k = b * n + a;
    const mix = (arr: Float32Array, s: number, o: number) =>
      lerp(lerp(arr[k * s + o]!, arr[(k + 1) * s + o]!, fu), lerp(arr[(k + n) * s + o]!, arr[(k + n + 1) * s + o]!, fu), fv);
    let amount = mix(grow, 1, 0);
    if (r(3) > amount) continue;
    const x = u * STEP;
    const z = v * STEP;
    let edge = 1;
    const lot = lots && t.lotAt(x0 + x, z0 + z, -1.5);
    if (lot) continue;
    const site = t.junction(z0 + z);
    const inside = site ? depthIn(site, z0 + z) : -Infinity;
    if (site?.kind === 'tunnel' && inside > -2 && inside < 15 && t.road.nearest(x0 + x, z0 + z, FLAT_HALF + 3)) continue;
    if (nearRoad && !(site?.kind === 'tunnel' && inside > 0)) {
      const hit = t.road.nearest(x0 + x, z0 + z, SHOULDER + 7);
      if (hit) edge = smoothstep(SHOULDER, SHOULDER + 4, Math.abs(hit.d));
      if (site?.kind === 'rest' && inside > -10 && (t.road.nearest(x0 + x, z0 + z, LOT_EDGE)?.d ?? 1) < 0) continue;
      if (r(4) > edge * 1.1 - 0.05) continue;
    }
    const y = g.landHeight(x0 + x, z0 + z);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    const shade = lerp(0.8, 1.35, r(5));
    amount = clamp(amount, 0.4, 1);
    out.push(x, y - 0.03, z, r(6) * Math.PI * 2, lerp(0.28, 0.75, r(7) ** 1.5) * amount * lerp(0.6, 1, edge),
      mix(tint, 3, 0) * shade, mix(tint, 3, 1) * shade, mix(tint, 3, 2) * shade);
  }
  return { tx, tz, blades: new Float32Array(out), minY, maxY };
}
