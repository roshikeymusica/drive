import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { inAir } from './atmosphere';
import { SEGMENT } from './gen/road';
import { STRUCTURES, structuresAt, type Structure, type StructureKind } from './gen/sites';
import { Terrain } from './gen/terrain';
import { BORE_SPRING, BORE_TOP, INSIDE_HALF } from './gen/width';
import { boreMaterial, roadsideMaterial } from './materials';
import { painted, unpack, type PropModel, type RGB } from './props';
import { Batch, shadowOnly, solid } from './scatter';

/** 이 거리까지 그린다. 그 밖은 안개에 가린다 */
const VIEW = 1900;
/** 세밀함을 바꾸는 거리(세밀, 중간)와 화면 밖인지 볼 때 쓰는 [중심 높이, 반지름] */
const SIZE: Record<StructureKind, { reach: readonly [number, number]; mid: number; radius: number }> = {
  bore: { reach: [26, 70], mid: 5, radius: 16.5 },
  deck: { reach: [30, 90], mid: 0, radius: 14 },
  portal: { reach: [45, 140], mid: 5, radius: 23 },
  arch: { reach: [70, 220], mid: -10, radius: 62 },
  rest: { reach: [55, 170], mid: 0, radius: 54 },
  lighthouse: { reach: [45, 190], mid: 9, radius: 13 },
  house_a: { reach: [42, 130], mid: 3, radius: 9 },
  house_b: { reach: [42, 130], mid: 4, radius: 9 },
  house_c: { reach: [42, 130], mid: 2, radius: 9 },
};

/** 모델을 받기 전이나 못 받았을 때 쓰는 단순한 모형 */
function placeholders(): Record<StructureKind, PropModel> {
  const mat = inAir(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }));
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, c: RGB) => painted(new THREE.BoxGeometry(w, h, d).translate(x, y + h / 2, z), c);
  const same = (...parts: THREE.BufferGeometry[]): PropModel => { const g = mergeGeometries(parts); return { near: g, far: g, material: mat }; };
  const stone: RGB = [0.24, 0.22, 0.2];
  const white: RGB = [0.66, 0.62, 0.55];
  const red: RGB = [0.36, 0.13, 0.07];
  const house = (w: number, h: number, d: number) => same(box(w, h + 2, d, 0, -2, 0, white), painted(new THREE.ConeGeometry(Math.hypot(w, d) / 2 + 0.4, 2, 4, 1).rotateY(Math.PI / 4).scale(w / Math.hypot(w, d) * 1.4, 1, d / Math.hypot(w, d) * 1.4).translate(0, h + 1, 0), red));
  const shell = new THREE.CylinderGeometry(INSIDE_HALF, INSIDE_HALF, 8, 16, 1, true, -Math.PI / 2, Math.PI).rotateX(-Math.PI / 2).scale(1, (BORE_TOP - 0.2) / INSIDE_HALF, 1).translate(0, 0.2, 4);
  const hole = INSIDE_HALF - 0.2;
  const gate = new THREE.Shape().moveTo(-18.9, -1.5).lineTo(-hole, -1.5).lineTo(-hole, BORE_SPRING).absellipse(0, BORE_SPRING, hole, BORE_TOP - 0.2 - BORE_SPRING, Math.PI, 0, true).lineTo(hole, -1.5).lineTo(18.9, -1.5).lineTo(18.9, 12.9).lineTo(-18.9, 12.9).closePath();
  return {
    bore: same(painted(shell, [0.1, 0.09, 0.08])),
    portal: same(painted(new THREE.ShapeGeometry(gate, 12), stone)),
    deck: same(box(26, 1.6, 4, 0, -1.7, 2, stone), ...[1, -1].map((s) => box(0.3, 1.1, 4, s * 12.6, 0, 2, stone))),
    arch: same(...[-42, -14, 14, 42].map((z) => box(20, 26, 2, 0, -27.7, z, stone))),
    rest: same(box(29, 0.4, 67, -26.2, -0.45, 0, [0.07, 0.07, 0.07]), box(8, 3.6, 16, -32.9, 0, 12, white)),
    lighthouse: same(painted(new THREE.CylinderGeometry(1.6, 2.5, 17, 14).translate(0, 6.5, 0), white), painted(new THREE.CylinderGeometry(1.3, 1.5, 3, 12).translate(0, 16.5, 0), red)),
    house_a: house(10, 5.8, 8),
    house_b: house(8, 6, 7),
    house_c: house(12, 3.6, 7.2),
  };
}

/** structures.glb 의 모델들. 빠진 것은 임시 모형으로 남는다 */
function structureModels(model: THREE.Group): Partial<Record<StructureKind, PropModel>> {
  model.updateMatrixWorld(true);
  const out: Partial<Record<StructureKind, PropModel>> = {};
  let outside: THREE.Material | null = null;
  for (const kind of STRUCTURES) {
    const [near, mid, far] = ['', '_mid', '_far'].map((k) => model.getObjectByName(kind + k));
    if (!(near instanceof THREE.Mesh && mid instanceof THREE.Mesh && far instanceof THREE.Mesh)) continue;
    const src = near.material as THREE.MeshStandardMaterial;
    const material = kind === 'bore' ? boreMaterial(src) : (outside ??= roadsideMaterial(src.clone()));
    out[kind] = { near: unpack(near), mid: unpack(mid), far: unpack(far), material };
  }
  return out;
}

interface Item { s: Structure; matrix: Float32Array }

/** 터널, 다리, 휴게소, 집, 등대. 구간마다 자리를 계산해 두고, 가까운 것만 세밀하게 그린다 */
export class Structures {
  readonly root = new THREE.Group();
  /** 진짜 모델이 왔는지 */
  ready = false;
  private readonly models = placeholders();
  private readonly levels = new Map<StructureKind, [Batch, Batch, Batch]>();
  private readonly shadows = new Map<StructureKind, Batch>();
  private readonly segments = new Map<number, Item[]>();
  private readonly frustum = new THREE.Frustum();
  private readonly view = new THREE.Matrix4();
  private terrain: Terrain;
  private detail = 1;

  constructor(seed: number) {
    this.terrain = new Terrain(seed);
    for (const kind of STRUCTURES) {
      const m = this.models[kind];
      const set: [Batch, Batch, Batch] = [new Batch(m, m.near), new Batch(m, m.near), new Batch(m, m.far)];
      this.levels.set(kind, set);
      for (const b of set) this.root.add(b.mesh);
      if (kind === 'bore') continue; // 산이 이미 그림자를 만든다
      const shadow = shadowOnly(new Batch(m, m.far));
      shadow.mesh.material = solid;
      this.shadows.set(kind, shadow);
      this.root.add(shadow.mesh);
    }
  }

  use(model: THREE.Group): void {
    Object.assign(this.models, structureModels(model));
    this.ready = true;
    for (const kind of STRUCTURES) {
      const m = this.models[kind];
      const shapes = [m.near, m.mid ?? m.near, m.far];
      this.levels.get(kind)!.forEach((b, i) => { b.mesh.geometry = shapes[i]!; b.mesh.material = m.material; });
      const s = this.shadows.get(kind);
      if (s) s.mesh.geometry = m.mid ?? m.far;
    }
  }

  setSeed(seed: number): void {
    this.terrain = new Terrain(seed);
    this.segments.clear();
  }

  setDetail(detail: number): void {
    this.detail = detail;
  }

  private items(k: number): Item[] {
    let list = this.segments.get(k);
    if (!list) {
      list = structuresAt(this.terrain, k).map((s) => ({ s, matrix: new Float32Array([...s.left, 0, 0, 1, 0, 0, ...s.front, 0, 0, s.y, 0, 1]) }));
      this.segments.set(k, list);
    }
    return list;
  }

  /** ox, oz 는 원점. sun 은 그림자 상자의 중심과 두 축, 반경 */
  update(camera: THREE.Camera, ox: number, oz: number, sun: { target: THREE.Vector3; right: THREE.Vector3; up: THREE.Vector3; range: number }): void {
    const e = camera.matrixWorld.elements;
    const [ex, ey, ez] = [e[12]!, e[13]!, e[14]!];
    this.view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const planes = this.frustum.setFromProjectionMatrix(this.view).planes.slice(0, 4);
    for (const set of this.levels.values()) for (const b of set) b.n = 0;
    for (const b of this.shadows.values()) b.n = 0;
    const first = Math.floor((ez + oz - VIEW) / SEGMENT);
    const last = Math.floor((ez + oz + VIEW) / SEGMENT);
    for (const k of this.segments.keys()) if (k < first - 1 || k > last + 1) this.segments.delete(k);
    const { target, right, up, range } = sun;
    for (let k = first; k <= last; k++) {
      for (const { s, matrix } of this.items(k)) {
        const size = SIZE[s.kind];
        const x = s.x - ox;
        const z = s.z - oz;
        const y = s.y + size.mid;
        const d = Math.hypot(x - ex, y - ey, z - ez);
        if (d > VIEW) continue;
        const shadow = this.shadows.get(s.kind);
        if (shadow && range > 0 && d < 330) {
          const dx = x - target.x;
          const dy = y - target.y;
          const dz = z - target.z;
          const u = dx * right.x + dy * right.y + dz * right.z;
          const v = dx * up.x + dy * up.y + dz * up.z;
          if (Math.abs(u) < range + size.radius && Math.abs(v) < range + size.radius) shadow.push(matrix, 0, x, z, 1, 1, 1);
        }
        if (planes.some((q) => q.normal.x * x + q.normal.y * y + q.normal.z * z + q.constant < -size.radius)) continue;
        const near = Math.max(0, d - size.radius * 0.6) / this.detail;
        this.levels.get(s.kind)![near < size.reach[0] ? 0 : near < size.reach[1] ? 1 : 2].push(matrix, 0, x, z, ...s.light);
      }
    }
    for (const set of this.levels.values()) for (const b of set) b.finish();
    for (const b of this.shadows.values()) { b.finish(); b.mesh.count = 0; }
  }
}
