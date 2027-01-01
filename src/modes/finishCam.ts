import type * as THREE from 'three';
import { approach, clamp, damp, lerp, smoothstep } from '../core/math';
import type { Ground } from '../vehicle/physics';
import type { Course } from '../world/gen/course';
import type { Frame } from './modes';

/** 카메라가 길 가운데에서 떨어질 수 있는 거리. 가드레일, 터널 벽, 다리 난간보다 안쪽이다 */
const INSIDE = 11.4;
/** 결승선 옆에서 잡는 시간 (초) */
const LINE = 1.5;
const RADIUS = 6.4;

/** 결승선을 통과한 뒤의 카메라: 결승선 옆 낮은 곳에서 한 번 잡고, 이어서 차 주위를 돈다 */
export class FinishCam {
  /** 차에서 보아 카메라가 있는 쪽. 왼쪽이 1 */
  private side: number;
  private near: number;
  private time = 0;
  private orbit = 0;
  private aside = 0;
  private lift = 0;

  /** crossed 가 false 면(상대가 포기했을 때) 결승선 장면은 건너뛴다. d 는 통과한 차가 길 가운데에서 왼쪽으로 떨어진 거리 */
  constructor(private readonly course: Course, private readonly ground: Ground, d: number, crossed = true) {
    if (!crossed) this.time = LINE;
    this.side = this.near = d > 0 ? -1 : 1;
  }

  /** 몇 번째 장면인지 돌려준다. result 면 결과 화면이 떠 있어서 차를 오른쪽에 놓는다 */
  shoot(camera: THREE.PerspectiveCamera, f: Frame, result: boolean, others: readonly { x: number; z: number }[] = []): number {
    this.time += f.real;
    const ox = f.x - f.px;
    const oz = f.z - f.pz;
    if (this.time < LINE && !result) {
      const p = this.course.spot(this.course.length + 15, this.side * INSIDE);
      camera.position.set(p.x - ox, this.ground.height(p.x, p.z, f.y) + 0.8, p.z - oz);
      camera.lookAt(f.px, f.y + 0.7, f.pz);
      camera.fov = 40;
      camera.updateProjectionMatrix();
      return 1;
    }
    this.orbit += f.real;
    const { road } = this.course;
    const here = road.nearest(f.x, f.z, 60);
    const yaw = here?.heading ?? 0;
    // 늘 길이 넓게 남은 쪽으로 돈다. 차가 반대쪽 끝으로 가면 앞을 지나 건너온다
    if (here && Math.abs(here.d) > 4) this.side = here.d > 0 ? -1 : 1;
    this.near = approach(this.near, this.side, f.real * 0.5);
    const turn = lerp(0.6, 2.55, 0.5 - 0.5 * Math.cos(this.orbit * 0.36 + 0.5)) * this.near;
    let x = f.x + Math.sin(yaw + turn) * RADIUS;
    let z = f.z + Math.cos(yaw + turn) * RADIUS;
    const hit = road.nearest(x, z, 60);
    const over = hit ? hit.d - clamp(hit.d, -INSIDE, INSIDE) : 0;
    if (hit && over) {
      x -= Math.cos(hit.heading) * over;
      z += Math.sin(hit.heading) * over;
    }
    // 다른 차가 카메라 자리를 지나가면 그 위로 비킨다
    const close = Math.min(99, ...others.map((o) => Math.hypot(o.x - x, o.z - z)));
    this.lift += (1 - smoothstep(3, 7, close) - this.lift) * damp(6, f.real);
    camera.position.set(x - ox, Math.max(f.y + 1.3 + this.lift * 1.3, this.ground.height(x, z, f.y) + 0.6), z - oz);
    this.aside += ((result ? 1.7 * Math.min(1, camera.aspect / 1.6) : 0) - this.aside) * damp(3, f.real);
    const dx = f.x - x;
    const dz = f.z - z;
    const k = this.aside / Math.hypot(dx, dz);
    camera.lookAt(f.px + dz * k, f.y + 0.75, f.pz - dx * k);
    camera.fov = 50;
    camera.updateProjectionMatrix();
    return 2;
  }
}
