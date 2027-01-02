import * as THREE from 'three';
import ChunkWorker from './chunkWorker?worker&inline';
import type { ChunkRequest } from './chunkWorker';
import { CHUNK, LOD_CELLS, PROPS, SCATTER, generateChunk, groundIndex, type ChunkData, type PropKind } from './gen/chunk';
import { Terrain } from './gen/terrain';
import { BORE_TOP, INSIDE_HALF } from './gen/width';
import { groundMaterial, roadMaterial } from './materials';
import type { Broken } from './obstacles';
import type { PropModel } from './props';
import { Scatter } from './scatter';

const VIEW = 1900; // 이 거리까지 만든다
const LOD_RANGE = [380, 820, 1350] as const;
const CLOSE = 230; // 세밀한 모형은 이 안의 청크에만 쓴다 (청크 중심까지의 거리라 차에서 50m 안쪽은 늘 세밀하다)
const MARGIN = 45; // 경계에서 왔다 갔다 할 때 다시 만들지 않도록 두는 여유
/** 이보다 먼 청크는 미리 만들어 둔 것이라 그리지 않는다 */
export const SIGHT = VIEW + CHUNK * 1.5;
const PER_FRAME = 2; // 한 프레임에 화면에 올리는 청크 수
const IN_FLIGHT = 2; // 일꾼 하나에 미리 맡겨 두는 일

interface Spot { x: number; z: number }

interface Loaded {
  lod: number;
  group: THREE.Group | null; // null 이면 비어 있는 먼바다
  close: boolean;
}

const pickShape = (m: PropModel, lod: number, close: boolean) => (lod > 0 ? m.far : close ? m.near : m.mid ?? m.near);
const scattered = new Set<PropKind>(SCATTER);
const keyOf = (cx: number, cz: number) => `${cx},${cz}`;

/** 땅의 삼각형을 [그대로 둘 것, 터널 구멍에 걸치는 것] 으로 나눈다. 구멍 속에 완전히 든 것은 버린다 */
function splitByBore(index: ArrayLike<number>, bore: Float32Array): [number[], number[]] {
  const plain: number[] = [];
  const edge: number[] = [];
  const wide = INSIDE_HALF - 0.05;
  for (let i = 0; i < index.length; i += 3) {
    const tri = [index[i]!, index[i + 1]!, index[i + 2]!];
    const d = tri.map((v) => bore[v * 2]!);
    const h = tri.map((v) => bore[v * 2 + 1]!);
    const [d0, d1, h0, h1] = [Math.min(...d), Math.max(...d), Math.min(...h), Math.max(...h)];
    // materials.ts 의 groundMaterial 이 구멍 내는 네모와 같아야 한다
    if (d0 > wide || d1 < -wide || h0 > BORE_TOP || h1 < -0.05) plain.push(...tri);
    else if (d0 < -wide + 0.05 || d1 > wide - 0.05 || h0 < 0 || h1 > BORE_TOP - 0.1) edge.push(...tri);
  }
  return [plain, edge];
}

/** 차 주변 청크를 만들고, 멀어진 청크는 그래픽 메모리까지 비운다. */
export class ChunkManager {
  readonly root = new THREE.Group();
  /** 나무, 덤불, 바위, 절벽은 청크 그룹에 넣지 않고 여기서 따로 그린다 */
  readonly scatter: Scatter;
  private readonly loaded = new Map<string, Loaded>();
  private readonly pending = new Map<string, number>(); // 청크 → 만들고 있는 lod
  private readonly workers: { worker: Worker; busy: number }[] = [];
  private readonly ready: ChunkData[] = [];
  private readonly ground = groundMaterial();
  private readonly road = roadMaterial();
  private readonly groundTunnel = groundMaterial(true);
  private readonly roadTunnel = roadMaterial(true);
  private readonly indices = LOD_CELLS.map((_, i) => new THREE.BufferAttribute(groundIndex(i), 1));
  private local: Terrain | null = null; // 일꾼을 못 쓸 때
  private walled = false;
  private finish: number | null = null;
  private epoch = 0;
  private ox = 0;
  private oz = 0;

  constructor(private seed: number, private readonly props: Record<PropKind, PropModel>, private readonly broken: Broken) {
    this.scatter = new Scatter(props);
    const count = Math.min(3, Math.max(1, (navigator.hardwareConcurrency || 4) - 2));
    try {
      for (let i = 0; i < count; i++) this.addWorker();
    } catch (e) {
      console.warn('Web Worker 를 쓸 수 없어 프레임마다 조금씩 만든다', e);
    }
  }

  private addWorker(): void {
    const slot = { worker: new ChunkWorker(), busy: 0 };
    slot.worker.onmessage = (e: MessageEvent<{ epoch: number; data: ChunkData }>) => {
      slot.busy--;
      if (e.data.epoch === this.epoch) this.ready.push(e.data.data);
    };
    slot.worker.onerror = (e) => {
      // 일꾼이 죽으면 빼고, 맡겼던 일은 다시 나눠 준다
      console.warn('청크 일꾼 오류', e.message);
      slot.worker.terminate();
      this.workers.splice(this.workers.indexOf(slot), 1);
      this.pending.clear();
    };
    this.workers.push(slot);
  }

  setSeed(seed: number, walled: boolean, finish: number | null = null): void {
    this.seed = seed;
    this.walled = walled;
    this.finish = finish;
    this.epoch++;
    this.pending.clear();
    this.ready.length = 0;
    this.local = null;
    for (const key of [...this.loaded.keys()]) this.unload(key);
  }

  /** 결승선만 옮긴다. 이미 만든 청크는 그대로 두므로, 차가 결승선 근처에 없을 때(출발 전)만 부른다 */
  setFinish(finish: number | null): void {
    this.finish = finish;
    this.local = null;
  }

  setOrigin(x: number, z: number): void {
    this.ox = x;
    this.oz = z;
    for (const [key, c] of this.loaded) if (c.group) this.place(c.group, key);
  }

  private place(g: THREE.Group, key: string): void {
    const [cx, cz] = key.split(',').map(Number) as [number, number];
    g.position.set(cx * CHUNK - this.ox, 0, cz * CHUNK - this.oz);
    g.updateMatrixWorld(true);
  }

  private static distance(cx: number, cz: number, x: number, z: number): number {
    return Math.hypot((cx + 0.5) * CHUNK - x, (cz + 0.5) * CHUNK - z);
  }

  private wantedLod(dist: number, current: number | undefined): number {
    const pick = (d: number) => {
      const i = LOD_RANGE.findIndex((r) => d < r);
      return i < 0 ? LOD_RANGE.length : i;
    };
    if (current !== undefined && current >= pick(dist - MARGIN) && current <= pick(dist + MARGIN)) return current;
    return pick(dist);
  }

  /** ahead 는 곧 화면이 옮겨 갈 곳. 그 주변도 미리 만들어 둔다 */
  update(x: number, z: number, ahead: Spot | null = null): void {
    const centers = ahead ? [{ x, z }, ahead] : [{ x, z }];
    const nearest = (cx: number, cz: number) => Math.min(...centers.map((c) => ChunkManager.distance(cx, cz, c.x, c.z)));
    for (const key of [...this.loaded.keys()]) {
      const [cx, cz] = key.split(',').map(Number) as [number, number];
      const dist = nearest(cx, cz);
      if (dist > VIEW + CHUNK) this.unload(key);
      const c = this.loaded.get(key);
      if (c?.group) c.group.visible = ChunkManager.distance(cx, cz, x, z) < SIGHT;
      if (c?.group && c.lod === 0 && dist < CLOSE !== c.close && Math.abs(dist - CLOSE) > 8) this.dress(c, dist < CLOSE);
    }

    for (let n = 0; n < PER_FRAME && this.ready.length; n++) {
      const data = this.ready.shift()!;
      this.pending.delete(keyOf(data.cx, data.cz));
      if (nearest(data.cx, data.cz) < VIEW + CHUNK) this.show(data);
      else n--;
    }

    const room = this.workers.length
      ? this.workers.reduce((n, w) => n + Math.max(0, IN_FLIGHT - w.busy), 0)
      : this.pending.size ? 0 : 1;
    if (room === 0) return;
    const jobs: { cx: number; cz: number; lod: number; rank: number }[] = [];
    const r = Math.ceil(VIEW / CHUNK);
    const checked = new Set<string>();
    centers.forEach((c, i) => {
      const mx = Math.floor(c.x / CHUNK);
      const mz = Math.floor(c.z / CHUNK);
      for (let cz = mz - r; cz <= mz + r; cz++) {
        for (let cx = mx - r; cx <= mx + r; cx++) {
          const dist = nearest(cx, cz);
          const key = keyOf(cx, cz);
          if (dist > VIEW || checked.has(key)) continue;
          checked.add(key);
          if (this.pending.has(key)) continue;
          const have = this.loaded.get(key);
          const lod = this.wantedLod(dist, have?.lod);
          if (have && (have.lod === lod || !have.group)) continue;
          // 아예 비어 있는 곳이 먼저, 세밀함만 바꾸는 건 나중, 미리 만드는 곳은 더 나중
          jobs.push({ cx, cz, lod, rank: dist + (have ? 500 : 0) + i * 1000 });
        }
      }
    });
    jobs.sort((a, b) => a.rank - b.rank);
    for (const job of jobs.slice(0, room)) this.request(job);
  }

  private request({ cx, cz, lod }: { cx: number; cz: number; lod: number }): void {
    this.pending.set(keyOf(cx, cz), lod);
    const slot = this.workers.reduce<(typeof this.workers)[number] | null>((a, b) => (!a || b.busy < a.busy ? b : a), null);
    if (slot) {
      slot.busy++;
      slot.worker.postMessage({ epoch: this.epoch, seed: this.seed, walled: this.walled, finish: this.finish, cx, cz, lod } satisfies ChunkRequest);
    } else {
      this.local ??= new Terrain(this.seed, this.walled, this.finish);
      this.ready.push(generateChunk(this.local, cx, cz, lod));
    }
  }

  private show(data: ChunkData): void {
    const key = keyOf(data.cx, data.cz);
    this.unload(key);
    const group = new THREE.Group();
    group.matrixAutoUpdate = true;
    if (data.ground) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(data.ground.positions, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(data.ground.normals, 3));
      g.setAttribute('color', new THREE.BufferAttribute(data.ground.colors, 3));
      const ground = (shape: THREE.BufferGeometry, material: THREE.Material) => {
        const mesh = new THREE.Mesh(shape, material);
        mesh.receiveShadow = true;
        mesh.castShadow = data.lod === 0;
        group.add(mesh);
      };
      const whole = this.indices[data.detail]!;
      const { bore } = data.ground;
      if (bore) {
        // 구멍에 걸치는 삼각형만 구멍 내는 재질로 그린다. 그 재질은 가려진 곳을 건너뛰지 못해 느리다
        const [plain, edge] = splitByBore(whole.array, bore);
        if (edge.length) {
          const cut = g.clone();
          cut.setAttribute('bore', new THREE.BufferAttribute(bore, 2));
          cut.setIndex(new THREE.BufferAttribute(new Uint16Array(edge), 1));
          ground(cut, this.groundTunnel);
        }
        g.setIndex(new THREE.BufferAttribute(new Uint16Array(plain), 1));
      } else g.setIndex(whole);
      ground(g, this.ground);
    }
    if (data.road) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(data.road.positions, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(data.road.normals, 3));
      g.setAttribute('lane', new THREE.BufferAttribute(data.road.lane, 2));
      g.setIndex(new THREE.BufferAttribute(data.road.index, 1));
      if (data.road.cover) g.setAttribute('cover', new THREE.BufferAttribute(data.road.cover, 2));
      const mesh = new THREE.Mesh(g, data.road.cover ? this.roadTunnel : this.road);
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    for (const kind of PROPS) {
      const list = data.props[kind];
      if (!list || scattered.has(kind)) continue;
      const model = this.props[kind];
      const mesh = new THREE.InstancedMesh(pickShape(model, data.lod, false), model.material, 0);
      mesh.instanceMatrix = new THREE.InstancedBufferAttribute(list.matrices, 16);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(list.tints, 3);
      mesh.count = list.matrices.length / 16;
      mesh.castShadow = data.lod === 0 && !model.thin;
      mesh.receiveShadow = data.lod === 0;
      mesh.userData.kind = kind;
      if (list.cells.length) {
        mesh.userData.cells = list.cells;
        for (const code of this.broken.inChunk(data.cx, data.cz)) this.erase(mesh, code);
      }
      group.add(mesh);
    }
    this.scatter.add(key, data);
    for (const code of this.broken.inChunk(data.cx, data.cz)) this.scatter.hide(key, code);
    const empty = group.children.length === 0;
    this.loaded.set(key, { lod: data.lod, group: empty ? null : group, close: false });
    if (empty) return;
    this.place(group, key);
    this.root.add(group);
  }

  /** 모형을 바꾼 뒤 부른다. 이미 깔린 청크도 새 모형으로 바꾼다 */
  refreshProps(): void {
    for (const c of this.loaded.values()) this.dress(c, c.close);
    this.scatter.refreshProps();
  }

  /** 거리에 맞는 모형을 입힌다 */
  private dress(c: Loaded, close: boolean): void {
    c.close = close;
    for (const o of c.group?.children ?? []) {
      if (!(o instanceof THREE.InstancedMesh)) continue;
      const model = this.props[o.userData.kind as PropKind];
      o.geometry = pickShape(model, c.lod, close);
      o.material = model.material;
      o.boundingSphere = null;
    }
  }

  /** 부서진 것을 제자리에서 지운다 (그루터기와 쓰러지는 모습은 wreckage 가 그린다) */
  hide(cx: number, cz: number, code: number): void {
    this.scatter.hide(keyOf(cx, cz), code);
    const group = this.loaded.get(keyOf(cx, cz))?.group;
    for (const o of group?.children ?? []) if (o instanceof THREE.InstancedMesh) this.erase(o, code);
  }

  private erase(mesh: THREE.InstancedMesh, code: number): void {
    const cells = mesh.userData.cells as Uint16Array | undefined;
    const i = cells?.indexOf(code) ?? -1;
    if (i < 0) return;
    (mesh.instanceMatrix.array as Float32Array).fill(0, i * 16, i * 16 + 15); // 크기를 0으로
    mesh.instanceMatrix.needsUpdate = true;
  }

  private unload(key: string): void {
    const c = this.loaded.get(key);
    this.loaded.delete(key);
    this.scatter.remove(key);
    if (!c?.group) return;
    this.root.remove(c.group);
    for (const o of c.group.children) {
      if (o instanceof THREE.InstancedMesh) {
        o.dispose(); // 모형은 모두가 나눠 쓰니 위치 정보만 비운다
      } else if (o instanceof THREE.Mesh) {
        const g = o.geometry as THREE.BufferGeometry;
        if (o.material === this.ground || o.material === this.groundTunnel) g.setIndex(null); // 같이 쓰는 삼각형 번호는 남겨 둔다
        g.dispose();
      }
    }
  }

  /** 가까운 곳이 얼마나 준비됐는지 0..1 */
  progress(x: number, z: number, radius: number): number {
    let need = 0;
    let have = 0;
    const r = Math.ceil(radius / CHUNK);
    const mx = Math.floor(x / CHUNK);
    const mz = Math.floor(z / CHUNK);
    for (let i = -r; i <= r; i++) {
      for (let j = -r; j <= r; j++) {
        if (ChunkManager.distance(mx + i, mz + j, x, z) > radius) continue;
        need++;
        if (this.loaded.has(keyOf(mx + i, mz + j))) have++;
      }
    }
    return need ? have / need : 1;
  }

  get stats(): { loaded: number; pending: number; workers: number } {
    return { loaded: this.loaded.size, pending: this.pending.size, workers: this.workers.length };
  }
}
