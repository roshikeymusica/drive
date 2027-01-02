import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RACE } from '../config/race';
import { inAir } from './atmosphere';
import { Course } from './gen/course';
import { bankOf } from './gen/road';
import type { Terrain } from './gen/terrain';
import { EDGE_LINE, LANE_WIDTH } from './gen/width';
import { painted, type RGB } from './props';
import { Cones, buildExtras } from './roadExtras';
import type { CarState } from '../vehicle/physics';

const WHITE: RGB = [0.82, 0.8, 0.76];
const BLACK: RGB = [0.03, 0.03, 0.035];
const STEEL: RGB = [0.5, 0.5, 0.52];
const ORANGE: RGB = [0.9, 0.24, 0.05];
const CELL = LANE_WIDTH / 4;
const POST = 14.2; // 기둥의 자리. 가드레일(12.7)보다 바깥이라 차가 닿지 않는다
const BEAM = 7.4; // 현수막 아래쪽 높이

/** 출발선과 출발 자리, 결승선의 체크무늬와 아치, 충전 발판과 공사 구간. 레이스 맵에만 있다 */
export class RaceLines {
  readonly root = new THREE.Group();
  private readonly solid = inAir(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }));
  // 포장과 같은 높이라 겹쳐 떨리지 않게 살짝 앞으로 당겨 그린다
  private readonly paint = inAir(new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
  }));
  private readonly places: { object: THREE.Object3D; x: number; z: number }[] = [];
  private readonly cones = new Cones();
  private ox = 0;
  private oz = 0;
  private moved = false;

  constructor() {
    this.root.add(this.cones.mesh);
  }

  set(terrain: Terrain | null): void {
    for (const { object } of this.places) {
      object.removeFromParent();
      object.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        o.geometry.dispose();
        const { map } = o.material as THREE.MeshStandardMaterial;
        if (!map) return; // 나머지 재질은 계속 쓴다
        map.dispose();
        (o.material as THREE.Material).dispose();
      });
    }
    this.places.length = 0;
    const course = terrain && new Course(terrain.road);
    this.cones.set(course);
    if (!course || !terrain) return;
    for (const { object, x, z } of buildExtras(course)) this.add(object, x, z);

    const start = new Paint(course, 0);
    start.checker(0, 2);
    for (let i = 0; i < RACE.columns * RACE.rows; i++) {
      // 앞 범퍼 바로 앞의 가로줄과 양옆의 짧은 줄
      const s = -3 - Math.floor(i / RACE.columns) * RACE.gap + 2.5;
      const d = -LANE_WIDTH * ((i % RACE.columns) + 0.5);
      start.rect(s, s + 0.14, d - 1.25, d + 1.25, WHITE);
      for (const side of [-1.25, 1.11]) start.rect(s - 1.1, s, d + side, d + side + 0.14, WHITE);
    }
    this.add(new THREE.Mesh(start.geometry(), this.paint), start.x, start.z);

    const line = new Paint(course, course.length);
    line.checker(0, 4);
    this.add(new THREE.Mesh(line.geometry(), this.paint), line.x, line.z);
    const p = course.spot(course.length, 0);
    const arch = new THREE.Mesh(archGeometry(), this.solid);
    arch.castShadow = true;
    arch.position.y = terrain.road.nearest(p.x, p.z, 5)!.y;
    arch.rotation.y = p.heading;
    this.add(arch, p.x, p.z);
  }

  private add(object: THREE.Object3D, x: number, z: number): void {
    (object as THREE.Mesh).receiveShadow = true;
    object.position.x = x - this.ox;
    object.position.z = z - this.oz;
    this.places.push({ object, x, z });
    this.root.add(object);
  }

  /** 차들이 라바콘을 치고 지나간다. 내 차가 쳤으면 true */
  update(cars: readonly CarState[], dt: number): boolean {
    const mine = this.cones.update(cars, dt, this.ox, this.oz, this.moved);
    this.moved = false;
    return mine;
  }

  setOrigin(x: number, z: number): void {
    this.moved = true;
    this.ox = x;
    this.oz = z;
    for (const p of this.places) {
      p.object.position.x = p.x - x;
      p.object.position.z = p.z - z;
    }
  }
}

/** 길바닥을 따라 붙는 칠 */
class Paint {
  readonly x: number;
  readonly z: number;
  private readonly pos: number[] = [];
  private readonly col: number[] = [];

  constructor(private readonly course: Course, private readonly at: number) {
    ({ x: this.x, z: this.z } = course.spot(at, 0));
  }

  private point(s: number, d: number): [number, number, number] {
    const p = this.course.spot(this.at + s, d);
    const h = this.course.road.nearest(p.x, p.z, 16)!;
    return [p.x - this.x, h.y - bankOf(h.curvature) * d + 0.02, p.z - this.z];
  }

  /** s 는 앞으로, d 는 왼쪽으로 */
  rect(s0: number, s1: number, d0: number, d1: number, color: RGB): void {
    const a = this.point(s0, d0);
    const b = this.point(s0, d1);
    const c = this.point(s1, d1);
    const e = this.point(s1, d0);
    this.pos.push(...a, ...e, ...b, ...b, ...e, ...c);
    for (let i = 0; i < 6; i++) this.col.push(...color);
  }

  checker(from: number, rows: number): void {
    const n = Math.round((EDGE_LINE * 2) / CELL);
    for (let r = 0; r < rows; r++) {
      for (let i = 0; i < n; i++) {
        const d = -EDGE_LINE + i * CELL;
        this.rect(from + r * CELL, from + (r + 1) * CELL, d, d + CELL, (r + i) % 2 ? WHITE : BLACK);
      }
    }
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeVertexNormals();
    return g;
  }
}

/** 길을 가로지르는 아치. 가운데가 길 중심, 바닥이 길 높이 */
function archGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const box = (w: number, h: number, l: number, x: number, y: number, z: number, color: RGB) =>
    parts.push(painted(new THREE.BoxGeometry(w, h, l).translate(x, y, z), color));
  const top = BEAM + CELL * 3;
  for (const side of [-1, 1]) {
    // 땅이 길보다 낮을 수 있어 기둥을 깊이 박는다
    for (const z of [-0.5, 0.5]) box(0.24, top + 3.3, 0.24, side * POST, (top + 0.3 - 3) / 2, z, STEEL);
    for (let y = 0.6; y < top; y += 1.3) box(0.12, 0.12, 1, side * POST, y, 0, STEEL);
    box(0.5, 2.2, 1.3, side * POST, 1.1, 0, ORANGE);
  }
  for (const y of [BEAM - 0.16, top + 0.16]) for (const z of [-0.5, 0.5]) box(POST * 2, 0.2, 0.2, 0, y, z, STEEL);
  box(POST * 2 + 0.3, 0.16, 1.3, 0, top + 0.34, 0, ORANGE);
  // 앞뒤 모두 체크무늬
  const n = Math.floor((POST * 2 - 0.4) / CELL);
  for (let i = 0; i < n; i++) {
    for (let r = 0; r < 3; r++) {
      box(CELL, CELL, 0.9, (i - (n - 1) / 2) * CELL, BEAM + (r + 0.5) * CELL, 0, (i + r) % 2 ? WHITE : BLACK);
    }
  }
  return mergeGeometries(parts);
}
