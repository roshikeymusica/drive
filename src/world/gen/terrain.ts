import { clamp, lerp, smoothstep } from '../../core/math';
import { fbm, noise1, noise2 } from '../../core/random';
import { Road, bankOf } from './road';

/** 길 옆으로 이만큼은 길 높이에 맞춰 평평하게 깎는다 */
export const FLAT_HALF = 12;
const BLEND = 26; // 그 바깥에서 원래 지형으로 돌아가는 폭
export const SEA_FLOOR = -24;
/** 길에서 바다 쪽으로 이보다 멀면 물속뿐이다 */
export const SEA_LIMIT = 760;

/** 땅 높이. 시드와 좌표만으로 정해진다. 바다 수면은 0. */
export class Terrain {
  readonly road: Road;

  constructor(readonly seed: number) {
    this.road = new Road(seed);
    this.road.railNeeded = (x, z, heading, y) =>
      this.natural(x - Math.cos(heading) * 30, z + Math.sin(heading) * 30) < y - 3.5;
  }

  /** 0: 완만한 비탈, 1: 깎아지른 절벽 */
  private cliffiness(z: number, salt: number): number {
    return smoothstep(0.42, 0.62, noise1(this.seed, z / 290, salt));
  }

  /** 길을 내기 전의 땅 */
  natural(x: number, z: number): number {
    const s = this.seed;
    const q = x - this.road.xAt(z);
    const y = this.road.elevation(z);
    if (q >= 0) {
      const hill = 22 + 120 * noise2(s, x / 620, z / 620, 31) ** 1.5;
      let h = y + hill * smoothstep(8, 280, q);
      h += 230 * smoothstep(260, 1300, q) * noise2(s, x / 760, z / 760, 32);
      h += (fbm(s, x / 150, z / 150, 33, 4) - 0.5) * 46 * smoothstep(14, 160, q);
      const cliff = this.cliffiness(z, 37);
      if (cliff > 0 && q > 17) {
        const top = 13 + 24 * noise1(s, z / 130, 38);
        const edge = 17 + 9 * noise1(s, z / 37, 39);
        h += cliff * top * smoothstep(edge, edge + 15, q);
        h += cliff * (noise2(s, x / 11, z / 11, 40) - 0.5) * 6 * smoothstep(edge, edge + 8, q) * (1 - smoothstep(60, 120, q));
      }
      return h;
    }
    const out = -q;
    const width = 48 + 165 * noise1(s, z / 520, 41) ** 2 + 22 * (noise1(s, z / 58, 42) - 0.5);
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
    const hit = this.road.nearest(x, z, FLAT_HALF + BLEND);
    if (!hit) return this.natural(x, z);
    const plane = hit.y - bankOf(hit.curvature) * clamp(hit.d, -FLAT_HALF, FLAT_HALF) - drop;
    const a = Math.abs(hit.d);
    if (a <= FLAT_HALF) return plane;
    return lerp(plane, this.natural(x, z), smoothstep(FLAT_HALF, FLAT_HALF + BLEND, a));
  }

  /** 숲이 우거진 정도 0..1 */
  forest(x: number, z: number): number {
    return smoothstep(0.46, 0.66, fbm(this.seed, x / 210, z / 210, 51, 3));
  }
}
