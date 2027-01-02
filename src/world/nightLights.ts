import * as THREE from 'three';
import { HEADS, LAMPS, night } from './atmosphere';
import { fixturesAt } from './gen/roadside';
import type { Terrain } from './gen/terrain';

const REACH = 340; // 가로등 빛이 길에 보이는 거리
const ARM = 2.3; // 기둥에서 길 쪽으로 뻗은 길이와 등의 높이 (assets/blender/roadside.py)
const TALL = 7.6;
const NOSE = 2.1; // 차 가운데에서 전조등까지
const HEAD_Y = 0.65;

/** 밤에 켜지는 가로등과 전조등의 자리를 셰이더에 알려 준다. 빛 자체는 atmosphere.ts 에서 계산한다 */
export class NightLights {
  private terrain: Terrain | null = null;
  private readonly lamps = new Map<number, { x: number; y: number; z: number }[]>();
  private readonly look = new THREE.Vector3();

  set(terrain: Terrain): void {
    this.terrain = terrain;
    this.lamps.clear();
  }

  private along(k: number): { x: number; y: number; z: number }[] {
    let list = this.lamps.get(k);
    if (!list) {
      if (this.lamps.size > 8) this.lamps.clear();
      const t = this.terrain!;
      const r = t.road.segment(k);
      list = [];
      for (let i = 0; i < r.count; i++) for (const f of fixturesAt(t, r, i)) {
        if (f.kind === 'lamp') list.push({ x: f.x - Math.cos(f.rot) * ARM, y: f.y + TALL, z: f.z + Math.sin(f.rot) * ARM });
      }
      this.lamps.set(k, list);
    }
    return list;
  }

  /** ox, oz 는 화면 좌표의 원점. cars 는 내 차와 가까운 차들의 자리 */
  update(camera: THREE.Camera, ox: number, oz: number, cars: readonly THREE.Matrix4[]): void {
    if (!this.terrain || night.uNight.value === 0) return;
    const { x, z } = camera.position;
    camera.getWorldDirection(this.look);
    const k = this.terrain.road.indexAt(z + oz);
    const near = [k - 1, k, k + 1].flatMap((i) => this.along(i)).map((l) => {
      const dx = l.x - ox - x;
      const dz = l.z - oz - z;
      return { l, far: Math.hypot(dx, dz), ahead: dx * this.look.x + dz * this.look.z };
    }).filter((l) => l.far < REACH && l.ahead > -30).sort((a, b) => a.far - b.far).slice(0, LAMPS + 1);
    // 자리가 모자라면 맨 끝의 가로등을 서서히 켠다
    const edge = near.length > LAMPS ? near.pop()!.far : REACH;
    near.forEach(({ l, far }, i) => night.uLamps.value[i]!.set(l.x - ox, l.y, l.z - oz, Math.min(1, (edge - far) / 30)));
    night.uLampCount.value = near.length;

    const heads = Math.min(cars.length, HEADS);
    for (let i = 0; i < heads; i++) {
      const e = cars[i]!.elements;
      night.uHeads.value[i]!.set(e[12]! + e[8]! * NOSE, e[13]! + HEAD_Y, e[14]! + e[10]! * NOSE, Math.atan2(e[8]!, e[10]!));
    }
    night.uHeadCount.value = heads;
  }
}
