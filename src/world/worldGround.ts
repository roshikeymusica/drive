import type { Ground } from '../vehicle/physics';
import { lerp } from '../core/math';
import { CHUNK, LOD_CELLS } from './gen/chunk';
import { LANE, RAIL_D, SEGMENT, bankOf, type RoadHit } from './gen/road';
import { Terrain } from './gen/terrain';

const STEP = CHUNK / LOD_CELLS[0];
const PAVED_HALF = 6.1;
const CAR_HALF = 0.95;

/**
 * 차가 딛는 땅. 화면에 그려지는 것과 똑같은 삼각형 높이를 돌려줘서
 * 차가 뜨거나 파묻혀 보이지 않는다. 청크가 아직 안 만들어졌어도 계산된다.
 */
export class WorldGround implements Ground {
  readonly terrain: Terrain;
  private readonly corners = new Map<string, number>();

  constructor(seed: number) {
    this.terrain = new Terrain(seed);
  }

  private corner(i: number, j: number): number {
    const key = `${i},${j}`;
    let h = this.corners.get(key);
    if (h === undefined) {
      if (this.corners.size > 3000) this.corners.clear();
      h = this.terrain.height(i * STEP, j * STEP);
      this.corners.set(key, h);
    }
    return h;
  }

  height(x: number, z: number): number {
    const hit = this.terrain.road.nearest(x, z, 6.5);
    const land = this.landHeight(x, z);
    if (!hit) return land;
    const a = Math.abs(hit.d);
    const surface = hit.y - bankOf(hit.curvature) * hit.d;
    return a <= PAVED_HALF ? surface : Math.max(land, lerp(surface, land, (a - PAVED_HALF) / 0.4));
  }

  /** 도로 포장을 뺀 땅 높이 */
  landHeight(x: number, z: number): number {
    const i = Math.floor(x / STEP);
    const j = Math.floor(z / STEP);
    const u = x / STEP - i;
    const v = z / STEP - j;
    const b = this.corner(i + 1, j);
    const c = this.corner(i, j + 1);
    return u + v <= 1
      ? this.corner(i, j) * (1 - u - v) + b * u + c * v
      : this.corner(i + 1, j + 1) * (u + v - 1) + b * (1 - v) + c * (1 - u);
  }

  paved(x: number, z: number): boolean {
    return this.terrain.road.nearest(x, z, PAVED_HALF) !== null;
  }

  rail(x: number, z: number): { nx: number; nz: number; depth: number } | null {
    const hit = this.terrain.road.nearest(x, z, 8.6);
    const limit = RAIL_D + CAR_HALF;
    if (!hit || hit.d > limit || !this.terrain.road.hasRail(hit.segment, hit.piece)) return null;
    return { nx: Math.cos(hit.heading), nz: -Math.sin(hit.heading), depth: limit - hit.d };
  }

  /** 가장 가까운 길의 오른쪽 차로 위, 지금 보던 쪽을 향해 */
  recover(x: number, z: number, heading: number): { x: number; y: number; z: number; heading: number } {
    const road = this.terrain.road;
    const hit: Pick<RoadHit, 'x' | 'z' | 'heading'> = road.nearest(x, z, 400) ?? this.pointAt(z);
    const forward = Math.cos(heading - hit.heading) >= 0;
    const d = forward ? -LANE : LANE;
    const px = hit.x + Math.cos(hit.heading) * d;
    const pz = hit.z - Math.sin(hit.heading) * d;
    return { x: px, z: pz, y: this.height(px, pz), heading: hit.heading + (forward ? 0 : Math.PI) };
  }

  private pointAt(z: number): { x: number; z: number; heading: number } {
    const seg = this.terrain.road.segment(Math.floor(z / SEGMENT));
    let i = 0;
    while (i < seg.count - 2 && seg.z[i + 1]! <= z) i++;
    return { x: seg.x[i]!, z: seg.z[i]!, heading: seg.heading[i]! };
  }
}
