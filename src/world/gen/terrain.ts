import { clamp, lerp, smoothstep } from '../../core/math';
import { fbm, noise1, noise2 } from '../../core/random';
import { Road, bankOf } from './road';
import { LOT_BLEND, carve, depthIn, junctionNear, lotsAt, type Junction, type Lot } from './sites';
import { FLAT_HALF, LOT_EDGE } from './width';

const BLEND = 26; // 평평하게 깎은 곳 바깥에서 원래 지형으로 돌아가는 폭
/** 언덕 쪽 절벽은 여기서부터 선다 */
const CLIFF_FROM = FLAT_HALF + 5;
const SEA_FLOOR = -24;
/** 길에서 바다 쪽으로 이보다 멀면 물속뿐이다 */
export const SEA_LIMIT = 760;

/** 땅 높이. 시드와 좌표만으로 정해진다. 바다 수면은 0. */
export class Terrain {
  readonly road: Road;
  private readonly lotCache = new Map<number, Lot[]>();

  /** walled: 길 양쪽을 처음부터 끝까지 가드레일로 막은 레이스용 맵. finish: 결승선의 z (null 이면 기본 자리) */
  constructor(readonly seed: number, readonly walled = false, finish: number | null = null) {
    this.road = new Road(seed, walled, finish);
    this.road.railNeeded = (x, z, heading, y) =>
      this.natural(x - Math.cos(heading) * 36, z + Math.sin(heading) * 36) < y - 3.5;
  }

  /** 0: 완만한 비탈, 1: 깎아지른 절벽 */
  private cliffiness(z: number, salt: number): number {
    return smoothstep(0.42, 0.62, noise1(this.seed, z / 290, salt));
  }

  /** 구간 k 의 집과 등대 */
  lots(k: number): Lot[] {
    let lots = this.lotCache.get(k);
    if (!lots) {
      if (this.lotCache.size > 40) this.lotCache.clear();
      this.lotCache.set(k, (lots = lotsAt(this, k)));
    }
    return lots;
  }
  /** 그 자리를 마당으로 쓰는 집이나 등대 */
  lotAt(x: number, z: number, margin = 0): Lot | null {
    return this.lots(this.road.indexAt(z)).find((l) => Math.hypot(x - l.x, z - l.z) < l.r + margin) ?? null;
  }
  junction(z: number): Junction | null {
    return junctionNear(this.seed, z);
  }

  /** 길을 내기 전의 땅 */
  natural(x: number, z: number): number {
    const q = x - this.road.xAt(z);
    const y = this.road.elevation(z);
    const h = this.land(x, z, q, y);
    const j = junctionNear(this.seed, z);
    return j ? Math.max(carve(this.seed, j, x, z, q, y, h), SEA_FLOOR) : h;
  }

  private land(x: number, z: number, q: number, y: number): number {
    const s = this.seed;
    if (q >= 0) {
      const hill = 22 + 120 * noise2(s, x / 620, z / 620, 31) ** 1.5;
      let h = y + hill * smoothstep(8, 280, q);
      h += 230 * smoothstep(260, 1300, q) * noise2(s, x / 760, z / 760, 32);
      h += (fbm(s, x / 150, z / 150, 33, 4) - 0.5) * 46 * smoothstep(14, 160, q);
      const cliff = this.cliffiness(z, 37);
      if (cliff > 0 && q > CLIFF_FROM) {
        const top = 13 + 24 * noise1(s, z / 130, 38);
        const edge = CLIFF_FROM + 9 * noise1(s, z / 37, 39);
        h += cliff * top * smoothstep(edge, edge + 15, q);
        h += cliff * (noise2(s, x / 11, z / 11, 40) - 0.5) * 6 * smoothstep(edge, edge + 8, q) * (1 - smoothstep(60, 120, q));
      }
      return h;
    }
    const out = -q;
    const width = FLAT_HALF + 36 + 165 * noise1(s, z / 520, 41) ** 2 + 22 * (noise1(s, z / 58, 42) - 0.5);
    const t = out / width;
    const slope = 1 - smoothstep(0.04, 1, t);
    const cliff = 1 - smoothstep(0.64, 0.97, t);
    let h = y * lerp(slope, cliff, this.cliffiness(z, 43));
    h += (fbm(s, x / 42, z / 42, 44, 3) - 0.5) * 9 * smoothstep(14, 45, out) * (1 - smoothstep(0.8, 1, t));
    h -= Math.max(0, out - width * 0.9) * 0.16;
    // 앞바다의 바위섬
    if (t > 1.05 && out < 620) {
      const rock = noise2(s, x / 64, z / 64, 48) - 0.8;
      if (rock > 0) h += (rock * 260 + noise2(s, x / 9, z / 9, 49) * 4) * smoothstep(1.05, 1.4, t) * (1 - smoothstep(420, 620, out)) * smoothstep(0, 0.03, rock);
    }
    return Math.max(h, SEA_FLOOR);
  }

  /** 길에 맞춰 깎은 땅. drop 은 길 표면 아래로 숨기는 깊이(먼 청크일수록 깊게) */
  height(x: number, z: number, drop = 0.12): number {
    const lot = this.lotAt(x, z, LOT_BLEND);
    if (lot) return lerp(lot.y - drop, this.graded(x, z, drop), smoothstep(lot.r, lot.r + LOT_BLEND, Math.hypot(x - lot.x, z - lot.z)));
    return this.graded(x, z, drop);
  }

  private graded(x: number, z: number, drop: number): number {
    const j = junctionNear(this.seed, z);
    const inside = j ? depthIn(j, z) : -Infinity;
    // 휴게소는 바다 쪽으로 넓게 고른다
    const yard = j?.kind === 'rest' ? (LOT_EDGE + 2 - FLAT_HALF) * smoothstep(-20, -4, inside) : 0;
    const hit = this.road.nearest(x, z, FLAT_HALF + BLEND + yard);
    if (!hit) return this.natural(x, z);
    const flat = FLAT_HALF + (hit.d < 0 ? yard : 0);
    const plane = hit.y - bankOf(hit.curvature) * clamp(hit.d, -FLAT_HALF, FLAT_HALF) - drop;
    const a = Math.abs(hit.d);
    // 터널 위로는 산이 그대로 지나가고, 다리 밑으로는 골짜기가 그대로 지나간다
    const through = j?.kind === 'tunnel' ? smoothstep(5, 13, inside) : j?.kind === 'bridge' ? smoothstep(1, 6, inside) : 0;
    const w = Math.max(through, a <= flat ? 0 : smoothstep(flat, flat + BLEND, a));
    return w === 0 ? plane : lerp(plane, this.natural(x, z), w);
  }

  /** 숲이 우거진 정도 0..1 */
  forest(x: number, z: number): number {
    return smoothstep(0.46, 0.66, fbm(this.seed, x / 210, z / 210, 51, 3));
  }
}
