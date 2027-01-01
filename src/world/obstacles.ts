import { CHUNK, PLANT_CELL_SIZE, plantAt, type Plant } from './gen/chunk';
import type { Terrain } from './gen/terrain';

/** 이번에 부순 나무 목록. 맵 자체는 그대로라 새로 시작하면 다시 서 있다. */
export class Broken {
  private readonly chunks = new Map<string, Set<string>>();

  private static key(gx: number, gz: number): string {
    const n = CHUNK / PLANT_CELL_SIZE;
    return `${Math.floor(gx / n)},${Math.floor(gz / n)}`;
  }
  add(gx: number, gz: number): void {
    const key = Broken.key(gx, gz);
    let set = this.chunks.get(key);
    if (!set) this.chunks.set(key, (set = new Set()));
    set.add(`${gx},${gz}`);
  }
  has(gx: number, gz: number): boolean {
    return this.chunks.get(Broken.key(gx, gz))?.has(`${gx},${gz}`) ?? false;
  }
  *inChunk(cx: number, cz: number): Generator<[number, number]> {
    for (const id of this.chunks.get(`${cx},${cz}`) ?? []) yield id.split(',').map(Number) as [number, number];
  }
  clear(): void {
    this.chunks.clear();
  }
}

export interface Obstacle {
  gx: number;
  gz: number;
  plant: Plant;
  radius: number;
  top: number;
  breakable: boolean;
}

/** 차 가까이에 있는 나무와 바위를 찾아 준다. 덤불과 작은 돌은 그냥 밟고 지나간다. */
export class Obstacles {
  private readonly cache = new Map<string, Obstacle | null>();

  constructor(private readonly terrain: Terrain, private readonly broken: Broken) {}

  near(x: number, z: number): Obstacle[] {
    const out: Obstacle[] = [];
    const cx = Math.floor(x / PLANT_CELL_SIZE);
    const cz = Math.floor(z / PLANT_CELL_SIZE);
    for (let gz = cz - 1; gz <= cz + 1; gz++) {
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        const o = this.at(gx, gz);
        if (o && !this.broken.has(gx, gz)) out.push(o);
      }
    }
    return out;
  }

  private at(gx: number, gz: number): Obstacle | null {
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
    const plant = plantAt(this.terrain, gx, gz);
    if (!plant || plant.kind === 'bush') return null;
    if (plant.kind === 'rock') {
      if (plant.sz < 0.5) return null;
      return { gx, gz, plant, radius: plant.sz * 1.05, top: plant.y + plant.sy * 1.2, breakable: false };
    }
    return { gx, gz, plant, radius: 0.32 * plant.sx, top: plant.y + 6 * plant.sy, breakable: true };
  }
}
