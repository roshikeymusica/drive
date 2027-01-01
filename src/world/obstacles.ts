import { CHUNK } from './gen/chunk';
import { CLIFF_CELL, CLIFF_SHAPE, PLANT_CELL_SIZE, cliffAt, cliffPoint, isRock, isTree, plantAt, type Placed } from './gen/plants';
import { SEGMENT, type RoadSegment } from './gen/road';
import { SOLIDS, structuresAt } from './gen/sites';
import type { Box } from '../vehicle/boxPush';
import { POLE_D, fixturesAt, type FixtureKind } from './gen/roadside';
import type { Terrain } from './gen/terrain';
import { PAVED_HALF } from './gen/width';

/** 이번에 부순 것들의 목록(청크마다 번호로). 맵 자체는 그대로라 새로 시작하면 다시 서 있다. */
export class Broken {
  private readonly chunks = new Map<string, Set<number>>();

  add(cx: number, cz: number, code: number): void {
    const key = `${cx},${cz}`;
    let set = this.chunks.get(key);
    if (!set) this.chunks.set(key, (set = new Set()));
    set.add(code);
  }
  has(cx: number, cz: number, code: number): boolean {
    return this.chunks.get(`${cx},${cz}`)?.has(code) ?? false;
  }
  inChunk(cx: number, cz: number): Iterable<number> {
    return this.chunks.get(`${cx},${cz}`) ?? [];
  }
  clear(): void {
    this.chunks.clear();
  }
}

export interface Obstacle {
  /** 속한 청크와 그 안의 번호 */
  cx: number;
  cz: number;
  code: number;
  item: Placed;
  radius: number;
  /** 있으면 동그라미 대신 네모로 친다 */
  box?: Box;
  top: number;
  breakable: boolean;
  /** 부술 때 차가 잃는 속도의 배율. 보통 나무가 1 */
  weight: number;
}

const POSTS: Record<FixtureKind, { radius: number; top: number; breakable: boolean }> = {
  marker: { radius: 0.07, top: 1, breakable: true },
  sign_left: { radius: 0.05, top: 2.9, breakable: true },
  sign_right: { radius: 0.05, top: 2.9, breakable: true },
  sign_rock: { radius: 0.05, top: 2.9, breakable: true },
  chev_left: { radius: 0.05, top: 1.9, breakable: true },
  chev_right: { radius: 0.05, top: 1.9, breakable: true },
  lamp: { radius: 0.14, top: 8, breakable: false },
  pole: { radius: 0.18, top: 10, breakable: false },
};

/** 차 가까이에 있는 나무, 바위, 길가 시설을 찾아 준다. 덤불과 작은 돌은 그냥 밟고 지나간다. */
export class Obstacles {
  private readonly cache = new Map<string, Obstacle | null>();
  private readonly walls = new Map<string, Obstacle[]>();
  private readonly posts = new Map<string, Obstacle[]>();
  private readonly houses = new Map<number, Obstacle[]>();

  constructor(private readonly terrain: Terrain, private readonly broken: Broken) {}

  near(x: number, z: number): Obstacle[] {
    // 레이스 맵에서는 모두 가드레일 바깥이다. 레일 너머로 나간 차 모서리가 걸리지 않게 한다
    if (this.terrain.walled) return [];
    const out: Obstacle[] = [];
    const keep = (o: Obstacle) => {
      if (!this.broken.has(o.cx, o.cz, o.code)) out.push(o);
    };
    const cx = Math.floor(x / PLANT_CELL_SIZE);
    const cz = Math.floor(z / PLANT_CELL_SIZE);
    for (let gz = cz - 1; gz <= cz + 1; gz++) {
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        const o = this.plant(gx, gz);
        if (o) keep(o);
      }
    }
    const k = Math.floor(z / SEGMENT);
    for (let i = k - 1; i <= k + 1; i++) for (const o of this.buildings(i)) if (Math.hypot(o.item.x - x, o.item.z - z) < o.radius + 6) out.push(o);
    const wx = Math.floor(x / CLIFF_CELL);
    const wz = Math.floor(z / CLIFF_CELL);
    for (let gz = wz - 1; gz <= wz + 1; gz++) for (let gx = wx - 1; gx <= wx + 1; gx++) out.push(...this.cliff(gx, gz));
    const hit = this.terrain.road.nearest(x, z, POLE_D + 4);
    if (hit && Math.abs(hit.d) > PAVED_HALF - 3) {
      const { segment: r, piece } = hit;
      const pieces = r.count - 1;
      for (let i = piece - 1; i <= piece + 2; i++) {
        // 구간의 끝에서는 이웃 구간을 본다
        if (i < 0) {
          const prev = this.terrain.road.segment(r.index - 1);
          this.roadside(prev, prev.count - 1 + i).forEach(keep);
        } else if (i >= pieces) this.roadside(this.terrain.road.segment(r.index + 1), i - pieces).forEach(keep);
        else this.roadside(r, i).forEach(keep);
      }
    }
    return out;
  }

  private roadside(r: RoadSegment, i: number): Obstacle[] {
    const key = `${r.index},${i}`;
    let list = this.posts.get(key);
    if (!list) {
      if (this.posts.size > 2000) this.posts.clear();
      const cx = Math.floor(r.x[i]! / CHUNK);
      const cz = Math.floor(r.z[i]! / CHUNK);
      list = fixturesAt(this.terrain, r, i).map(({ code, ...f }) => {
        const { radius, top, breakable } = POSTS[f.kind];
        return { cx, cz, code, item: { ...f, sx: 1, sy: 1, sz: 1, tint: 1 }, radius, top: f.y + top, breakable, weight: 0.12 };
      });
      this.posts.set(key, list);
    }
    return list;
  }

  /** 구간 k 의 건물과 터널 입구 벽 */
  private buildings(k: number): Obstacle[] {
    let list = this.houses.get(k);
    if (!list) {
      if (this.houses.size > 20) this.houses.clear();
      list = structuresAt(this.terrain, k).flatMap((s) => (SOLIDS[s.kind] ?? []).map(([l, f, halfX, halfZ, high]) => ({
        cx: 0, cz: 0, code: -1, weight: 1, breakable: false,
        item: {
          kind: s.kind, x: s.x + s.left[0] * l + s.front[0] * f, y: s.y + s.front[1] * f, z: s.z + s.left[2] * l + s.front[2] * f,
          rot: Math.atan2(s.front[0], s.front[2]), sx: 1, sy: 1, sz: 1, tint: 1,
        },
        box: { rot: Math.atan2(s.front[0], s.front[2]), halfX, halfZ },
        radius: Math.hypot(halfX, halfZ), top: s.y + high,
      })));
      this.houses.set(k, list);
    }
    return list;
  }

  /** 절벽 조각은 나란히 선 동그라미 셋으로 친다 */
  private cliff(gx: number, gz: number): Obstacle[] {
    const key = `${gx},${gz}`;
    let list = this.walls.get(key);
    if (!list) {
      if (this.walls.size > 1000) this.walls.clear();
      const c = cliffAt(this.terrain, gx, gz);
      list = [];
      if (c) {
        const { half, high, out } = CLIFF_SHAPE[c.kind];
        const radius = half * 0.36 * c.sx;
        for (const side of [-0.55, 0, 0.55]) {
          const [x, , z] = cliffPoint(c, [half * side, 0, out * (side ? 0.45 : 0.8) - half * 0.36]);
          list.push({ cx: 0, cz: 0, code: -1, item: { ...c, x, z }, radius, top: c.y + high * 0.7 * c.sy, breakable: false, weight: 1 });
        }
      }
      this.walls.set(key, list);
    }
    return list;
  }

  private plant(gx: number, gz: number): Obstacle | null {
    const key = `${gx},${gz}`;
    let o = this.cache.get(key);
    if (o === undefined) {
      if (this.cache.size > 2000) this.cache.clear();
      o = this.make(gx, gz);
      this.cache.set(key, o);
    }
    return o;
  }

  private make(gx: number, gz: number): Obstacle | null {
    const item = plantAt(this.terrain, gx, gz);
    if (!item || !(isTree(item.kind) || isRock(item.kind))) return null;
    const n = CHUNK / PLANT_CELL_SIZE;
    const cx = Math.floor(gx / n);
    const cz = Math.floor(gz / n);
    const at = { cx, cz, code: (gz - cz * n) * n + gx - cx * n, item, weight: item.sx };
    if (isRock(item.kind)) {
      if (item.sz < 0.5) return null;
      return { ...at, radius: item.sz * 0.9, top: item.y + item.sy, breakable: false };
    }
    return { ...at, radius: 0.28 * item.sx, top: item.y + 6 * item.sy, breakable: true };
  }
}
