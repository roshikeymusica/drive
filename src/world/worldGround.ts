import type { Ground, RailHit } from '../vehicle/physics';
import { lerp } from '../core/math';
import { CHUNK, LOD_CELLS } from './gen/chunk';
import { bankOf, type RoadHit } from './gen/road';
import { daylight, depthIn } from './gen/sites';
import { shutAt } from './gen/extras';
import { Terrain } from './gen/terrain';
import { SKIES } from './gen/weather';
import { BRIDGE_WALL, CROWN, INSIDE_HALF, LANE, LOT_EDGE, PAVED_HALF, RAIL_D, SHOULDER, TUNNEL_WALL, WALK } from './gen/width';

const STEP = CHUNK / LOD_CELLS[0];
const CAR_HALF = 0.95;

/**
 * 차가 딛는 땅. 화면에 그려지는 것과 똑같은 삼각형 높이를 돌려줘서
 * 차가 뜨거나 파묻혀 보이지 않는다. 청크가 아직 안 만들어졌어도 계산된다.
 */
export class WorldGround implements Ground {
  readonly terrain: Terrain;
  readonly grip: number;
  private readonly corners = new Map<string, number>();

  constructor(seed: number, walled = false, finish: number | null = null) {
    this.terrain = new Terrain(seed, walled, finish);
    this.grip = SKIES[this.terrain.road.weather.sky].grip;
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

  /** 터널이나 다리 위의 길바닥. 산 위나 다리 밑이면 null */
  private deck(x: number, z: number, y?: number): { hit: RoadHit; surface: number; inside: number; kind: string } | null {
    const j = this.terrain.junction(z);
    if (!j || j.kind === 'rest') return null;
    const inside = depthIn(j, z);
    if (inside < -6) return null;
    const hit = this.terrain.road.nearest(x, z, INSIDE_HALF + 1.4);
    if (!hit) return null;
    const surface = hit.y - bankOf(hit.curvature) * hit.d;
    if (y !== undefined && (y < surface - 3 || (j.kind === 'tunnel' && y > surface + CROWN - 1.5))) return null;
    return { hit, surface, inside, kind: j.kind };
  }

  crest(z: number): number {
    return this.terrain.road.crest(z);
  }

  /** 휴게소 마당 */
  private yard(x: number, z: number): RoadHit | null {
    const j = this.terrain.junction(z);
    if (j?.kind !== 'rest' || depthIn(j, z) < 0) return null;
    const hit = this.terrain.road.nearest(x, z, LOT_EDGE);
    return hit && hit.d < 0 ? hit : null;
  }

  height(x: number, z: number, y?: number): number {
    const over = this.deck(x, z, y);
    if (over && over.inside > 0 && Math.abs(over.hit.d) < INSIDE_HALF) return over.surface + (Math.abs(over.hit.d) > WALK ? 0.14 : 0);
    const hit = over || !this.underground(z) ? this.terrain.road.nearest(x, z, SHOULDER) : null;
    const yard = this.yard(x, z);
    const land = yard ? Math.max(this.landHeight(x, z), yard.y - 0.05) : this.landHeight(x, z);
    if (!hit) return land;
    const a = Math.abs(hit.d);
    const surface = hit.y - bankOf(hit.curvature) * hit.d;
    return a <= PAVED_HALF ? surface : Math.max(land, lerp(surface, land, (a - PAVED_HALF) / (SHOULDER - PAVED_HALF)));
  }

  /** 길이 땅 겉면에 없는 곳(터널, 다리) */
  private underground(z: number): boolean {
    const j = this.terrain.junction(z);
    return j !== null && j.kind !== 'rest' && depthIn(j, z) > 0;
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

  /** 카메라가 터널 벽 밖으로 나가지 않게 안쪽으로 당긴 자리 */
  confine(x: number, z: number, y: number): { x: number; z: number } {
    const over = this.deck(x, z, y);
    if (!over || over.kind !== 'tunnel' || over.inside < 0) return { x, z };
    const { hit } = over;
    const extra = Math.abs(hit.d) - (TUNNEL_WALL - 0.35);
    if (extra <= 0) return { x, z };
    const side = Math.sign(hit.d);
    return { x: x - side * extra * Math.cos(hit.heading), z: z + side * extra * Math.sin(hit.heading) };
  }

  /** 터널 안이면 들머리의 자리와 어두운 정도 */
  indoors(x: number, z: number, y: number): { x: number; y: number; z: number; dark: number } | null {
    const j = this.terrain.junction(z);
    const over = j?.kind === 'tunnel' ? this.deck(x, z, y) : null;
    if (!j || !over || over.inside <= 0) return null;
    return { x: over.hit.x, y: over.surface, z: j.z - j.half, dark: 1 - daylight(over.inside) };
  }

  paved(x: number, z: number, y?: number): boolean {
    if (this.underground(z)) return this.deck(x, z, y) !== null;
    return this.terrain.road.nearest(x, z, PAVED_HALF) !== null || this.yard(x, z) !== null;
  }

  /** 레이스 맵의 양쪽 벽. 높이를 보지 않고, 얼마나 깊이 들어갔든 길 쪽으로 밀어낸다 */
  private wall(x: number, z: number): RailHit | null {
    const road = this.terrain.road;
    const h = road.nearest(x, z, 60) ?? road.nearest(road.xAt(z), z, 5)!;
    const j = this.terrain.junction(z);
    let limit = RAIL_D;
    if (j && j.kind !== 'rest') {
      // 가드레일에서 벽이나 난간으로 서서히 좁아져 모서리에 걸리지 않는다
      limit = Math.min(limit, (j.kind === 'tunnel' ? TUNNEL_WALL : BRIDGE_WALL) + Math.max(0, -depthIn(j, z)) * 0.3);
    }
    const d = (x - h.x) * Math.cos(h.heading) - (z - h.z) * Math.sin(h.heading);
    const side = Math.sign(d);
    // 공사 구간도 가드레일처럼 밀어낸다. 비스듬한 들머리에서는 그 면에 맞춰 민다
    const shut = shutAt(this.terrain.road, h.z, RAIL_D);
    if (shut && d * shut.side > shut.edge - CAR_HALF * 1.1) {
      const long = Math.hypot(1, shut.slope);
      const depth = (d * shut.side - shut.edge) / long + CAR_HALF;
      const across = -shut.side / long;
      const along = shut.slope / long;
      const cos = Math.cos(h.heading);
      const sin = Math.sin(h.heading);
      return depth > 0 ? { nx: across * cos + along * sin, nz: -across * sin + along * cos, depth, solid: true } : null;
    }
    const depth = Math.abs(d) - limit + CAR_HALF;
    if (depth <= 0) return null;
    return { nx: -side * Math.cos(h.heading), nz: side * Math.sin(h.heading), depth, solid: true };
  }

  rail(x: number, z: number, y?: number): RailHit | null {
    if (this.terrain.walled) return this.wall(x, z);
    const over = this.deck(x, z, y);
    if (over) {
      // 들머리에서는 벽이 밖에서부터 서서히 좁아져 모서리에 걸리지 않는다
      const { hit: h, inside, kind } = over;
      const wall = (kind === 'tunnel' ? TUNNEL_WALL : BRIDGE_WALL) - CAR_HALF + Math.max(0, -inside) * 0.3;
      const side = Math.sign(h.d);
      const deep = Math.abs(h.d) - wall;
      if (deep > 0 && (inside > 0 || deep < 1.2)) return { nx: -side * Math.cos(h.heading), nz: side * Math.sin(h.heading), depth: deep };
      if (inside > 0) return null;
    }
    const hit = this.terrain.road.nearest(x, z, RAIL_D + 1.3);
    const limit = CAR_HALF - RAIL_D;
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
    const seg = this.terrain.road.segment(this.terrain.road.indexAt(z));
    let i = 0;
    while (i < seg.count - 2 && seg.z[i + 1]! <= z) i++;
    return { x: seg.x[i]!, z: seg.z[i]!, heading: seg.heading[i]! };
  }
}
