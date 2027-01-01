import * as THREE from 'three';
import { SCATTER, CHUNK, type ChunkData, type Instances, type PropKind, type ScatterKind } from './gen/chunk';
import { CLIFFS, TREES, isRock, isTree } from './gen/plants';
import { SIGHT } from './chunkManager';
import type { PropModel } from './props';

/** 세밀함을 바꾸는 거리(m, 크기 1 기준): 세밀, 중간, 단순. 나무는 그 뒤로 그림 한 장(빌보드)이 된다 */
const REACH = {
  tree: [34, 90, 180],
  bush: [15, 45, 230],
  rock: [14, 48, 330],
  cliff: [48, 150, 900],
} as const;
const reachOf = (k: ScatterKind) =>
  isTree(k) ? REACH.tree : isRock(k) ? REACH.rock : (CLIFFS as readonly string[]).includes(k) ? REACH.cliff : REACH.bush;
/** 크기 1 일 때 중심 높이와 반지름. 화면 밖인지 볼 때 쓴다 */
const boundOf = (k: ScatterKind) =>
  isTree(k) ? [5, 7.5] as const : (CLIFFS as readonly string[]).includes(k) ? [3, 9] as const : [0.5, 2] as const;

/** 넘치면 알아서 커지는 인스턴스 목록 */
export class Batch {
  readonly mesh: THREE.InstancedMesh;
  n = 0;
  private matrices = new Float32Array(16 * 64);
  private colors = new Float32Array(3 * 64);

  constructor(model: PropModel, geometry: THREE.BufferGeometry) {
    this.mesh = new THREE.InstancedMesh(geometry, model.material, 0);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.receiveShadow = true;
    this.attach();
  }

  private attach(): void {
    this.mesh.dispose(); // 그래픽 메모리에 있던 옛 목록을 비운다
    this.mesh.instanceMatrix = new THREE.InstancedBufferAttribute(this.matrices, 16).setUsage(THREE.DynamicDrawUsage);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage);
  }

  push(src: Float32Array, at: number, dx: number, dz: number, r: number, g: number, b: number): void {
    if (this.n * 16 >= this.matrices.length) {
      const grow = (a: Float32Array) => { const out = new Float32Array(a.length * 2); out.set(a); return out; };
      this.matrices = grow(this.matrices);
      this.colors = grow(this.colors);
      this.attach();
    }
    const o = this.n * 16;
    const m = this.matrices;
    for (let k = 0; k < 16; k++) m[o + k] = src[at + k]!;
    m[o + 12]! += dx;
    m[o + 14]! += dz;
    const c = this.n++ * 3;
    this.colors[c] = r;
    this.colors[c + 1] = g;
    this.colors[c + 2] = b;
  }

  /** 가까운 것부터 그리게 순서를 바꾼다. 뒤에 가려진 잎을 그래픽카드가 건너뛸 수 있다 */
  sort(ex: number, ez: number): void {
    const { matrices: m, colors: c, n } = this;
    if (n < 2) return;
    const far = Array.from({ length: n }, (_, i) => Math.hypot(m[i * 16 + 12]! - ex, m[i * 16 + 14]! - ez));
    const order = far.map((_, i) => i).sort((a, b) => far[a]! - far[b]!);
    const m0 = m.slice(0, n * 16);
    const c0 = c.slice(0, n * 3);
    order.forEach((from, to) => {
      m.set(m0.subarray(from * 16, from * 16 + 16), to * 16);
      c.set(c0.subarray(from * 3, from * 3 + 3), to * 3);
    });
  }

  finish(): void {
    this.mesh.count = this.n;
    this.mesh.visible = this.n > 0;
    if (!this.n) return;
    for (const [a, size] of [[this.mesh.instanceMatrix, 16], [this.mesh.instanceColor!, 3]] as const) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.n * size);
      a.needsUpdate = true;
    }
  }
}

/** 그림자 지도에만 나오고 화면에는 그리지 않는다 */
export function shadowOnly(b: Batch): Batch {
  const { mesh } = b;
  mesh.castShadow = true;
  mesh.onBeforeShadow = () => { mesh.count = b.n; };
  mesh.onAfterShadow = () => { mesh.count = 0; };
  return b;
}

/** 그림자 지도에는 깊이만 그려서 색은 상관없다 */
export const solid = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });

interface Patch { x: number; z: number; lists: { kind: ScatterKind; data: Instances }[] }

/**
 * 차 주변의 나무, 덤불, 바위, 절벽. 청크 단위가 아니라 하나하나 거리를 재서
 * 가까운 것만 세밀하게 그리고, 화면 밖은 건너뛴다.
 */
export class Scatter {
  readonly root = new THREE.Group();
  private readonly patches = new Map<string, Patch>();
  private readonly levels = new Map<ScatterKind, [Batch, Batch, Batch]>();
  private readonly shadows = new Map<ScatterKind, Batch>();
  private readonly forest: Batch;
  private readonly frustum = new THREE.Frustum();
  private readonly view = new THREE.Matrix4();
  private readonly last = new THREE.Matrix4();
  private readonly lastSun = new THREE.Vector3();
  private dirty = true;
  private detail = 1;

  constructor(private readonly props: Record<PropKind, PropModel>) {
    for (const kind of SCATTER) {
      const m = props[kind];
      const set: [Batch, Batch, Batch] = [new Batch(m, m.near), new Batch(m, m.mid ?? m.near), new Batch(m, m.far)];
      const shadow = shadowOnly(new Batch(m, m.shadow ?? m.far));
      shadow.mesh.material = solid;
      this.levels.set(kind, set);
      this.shadows.set(kind, shadow);
      for (const b of [...set, shadow]) this.root.add(b.mesh);
    }
    this.forest = new Batch(props.forest, props.forest.far);
    this.root.add(this.forest.mesh);
  }

  /** 모형이 바뀐 뒤 부른다 */
  refreshProps(): void {
    for (const kind of SCATTER) {
      const m = this.props[kind];
      const shapes = [m.near, m.mid ?? m.near, m.far];
      this.levels.get(kind)!.forEach((b, i) => { b.mesh.geometry = shapes[i]!; b.mesh.material = (i && m.cheap) || m.material; });
      const s = this.shadows.get(kind)!.mesh;
      s.geometry = m.shadow ?? m.far;
    }
    this.forest.mesh.geometry = this.props.forest.far;
    this.forest.mesh.material = this.props.forest.material;
    this.dirty = true;
  }

  /** 낮은 그래픽 옵션에서는 세밀한 모형을 더 가까이에만 쓴다 */
  setDetail(detail: number): void {
    this.detail = detail;
    this.dirty = true;
  }

  add(key: string, data: ChunkData): void {
    const lists = SCATTER.flatMap((kind) => (data.props[kind] ? [{ kind, data: data.props[kind] }] : []));
    if (lists.length) this.patches.set(key, { x: data.cx * CHUNK, z: data.cz * CHUNK, lists });
    this.dirty = true;
  }

  remove(key: string): void {
    if (this.patches.delete(key)) this.dirty = true;
  }

  hide(key: string, code: number): void {
    for (const { data } of this.patches.get(key)?.lists ?? []) {
      const i = data.cells.indexOf(code);
      if (i >= 0) data.matrices.fill(0, i * 16, i * 16 + 15); // 크기를 0으로
    }
    this.dirty = true;
  }

  /** ox, oz 는 원점. sun 은 그림자 상자의 중심과 두 축, 반경 */
  update(camera: THREE.Camera, ox: number, oz: number, sun: { target: THREE.Vector3; right: THREE.Vector3; up: THREE.Vector3; range: number }): void {
    camera.updateMatrixWorld();
    this.view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (!this.dirty && this.view.equals(this.last) && sun.target.equals(this.lastSun)) return;
    this.dirty = false;
    this.last.copy(this.view);
    this.lastSun.copy(sun.target);
    const planes = this.frustum.setFromProjectionMatrix(this.view).planes.slice(0, 4); // 옆과 위아래
    const e = camera.matrixWorld.elements;
    const [ex, ey, ez] = [e[12]!, e[13]!, e[14]!];
    for (const set of this.levels.values()) for (const b of set) b.n = 0;
    for (const b of this.shadows.values()) b.n = 0;
    this.forest.n = 0;
    const { target, right, up, range } = sun;
    const tr = target.dot(right);
    const tu = target.dot(up);

    for (const p of this.patches.values()) {
      const dx = p.x - ox;
      const dz = p.z - oz;
      if (Math.hypot(dx + CHUNK / 2 - ex, dz + CHUNK / 2 - ez) > SIGHT) continue; // 미리 만들어 둔 곳
      // 청크가 통째로 화면 밖이면 그림자만 본다
      const seen = planes.every((q) => q.normal.x * (dx + CHUNK / 2) + q.normal.y * 60 + q.normal.z * (dz + CHUNK / 2) + q.constant > -260);
      const shaded = range > 0 && Math.hypot(dx + CHUNK / 2 - target.x, dz + CHUNK / 2 - target.z) < range * 1.5 + 260;
      if (!seen && !shaded) continue;
      for (const { kind, data } of p.lists) {
        const reach = reachOf(kind);
        const [mid, radius] = boundOf(kind);
        const set = this.levels.get(kind)!;
        const shadow = this.shadows.get(kind)!;
        const tree = (TREES as readonly string[]).indexOf(kind);
        const m = data.matrices;
        for (let i = 0, a = 0; a < m.length; i++, a += 16) {
          const size = Math.hypot(m[a]!, m[a + 2]!);
          if (size === 0) continue;
          const x = m[a + 12]! + dx;
          const y = m[a + 13]! + mid * size;
          const z = m[a + 14]! + dz;
          const r = radius * size;
          const tint = data.tints[i * 3]!;
          const d = Math.hypot(x - ex, y - ey, z - ez) / size;
          if (shaded && d < 320) {
            const u = x * right.x + y * right.y + z * right.z - tr;
            const v = x * up.x + y * up.y + z * up.z - tu;
            if (Math.abs(u) < range + r && Math.abs(v) < range + r) shadow.push(m, a, dx, dz, tint, tint, tint);
          }
          if (!seen || planes.some((q) => q.normal.x * x + q.normal.y * y + q.normal.z * z + q.constant < -r)) continue;
          const k = d / this.detail;
          const lv = k < reach[0] ? 0 : k < reach[1] ? 1 : k < reach[2] ? 2 : 3;
          if (lv !== 3) set[lv].push(m, a, dx, dz, tint, tint, tint);
          else if (tree >= 0) this.forest.push(m, a, dx, dz, tint, tree, 0);
        }
      }
    }
    for (const set of this.levels.values()) {
      for (const b of set) {
        b.sort(ex, ez);
        b.finish();
      }
    }
    for (const b of this.shadows.values()) { b.finish(); b.mesh.count = 0; }
    this.forest.finish();
  }
}
