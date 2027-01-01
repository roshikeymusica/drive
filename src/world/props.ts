import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hash } from '../core/random';
import { inAir } from './atmosphere';
import type { PropKind } from './gen/chunk';
import { BUSHES, CLIFFS, ROCKS, TREES } from './gen/plants';
import { billboardMaterial, foliageMaterial, leafMaterial, plainFoliage, roadsideMaterial, stoneMaterial, wireMaterial, type RoadTextures } from './materials';

/** 나무, 바위, 가드레일 모형. 하나만 만들어 두고 모든 청크가 나눠 쓴다(인스턴싱). */
export interface PropModel {
  near: THREE.BufferGeometry;
  /** 세밀한 청크 안에서도 차에서 떨어진 곳에 쓴다. 없으면 near */
  mid?: THREE.BufferGeometry;
  far: THREE.BufferGeometry;
  material: THREE.Material;
  /** mid 와 far 에 쓰는 가벼운 재질. 없으면 material */
  cheap?: THREE.Material;
  /** 그림자에만 쓰는 모형. 구멍 뚫린 그림이 없어 값이 싸다. 없으면 far */
  shadow?: THREE.BufferGeometry;
  /** 너무 가늘어서 그림자를 만들지 않는다 */
  thin?: boolean;
}

export type RGB = readonly [number, number, number];

/** 색을 정점에 칠한다. 아래쪽은 어둡게 해서 그늘진 느낌을 낸다 */
export function painted(g: THREE.BufferGeometry, color: RGB, shade = 0): THREE.BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g;
  out.deleteAttribute('uv');
  const pos = out.getAttribute('position');
  out.computeBoundingBox();
  const { min, max } = out.boundingBox!;
  const c = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const k = 1 - shade + shade * ((pos.getY(i) - min.y) / (max.y - min.y || 1));
    for (let a = 0; a < 3; a++) c[i * 3 + a] = color[a]! * k;
  }
  out.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return out;
}

/** 울퉁불퉁한 덩어리. 잎 뭉치와 바위에 쓴다 */
function blob(id: number, detail: number, rough: number, r: RGB, at: RGB): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const pos = g.getAttribute('position');
  const n = new THREE.Vector3();
  const normals = g.getAttribute('normal');
  for (let i = 0; i < pos.count; i++) {
    n.fromBufferAttribute(pos, i);
    const q = (v: number) => Math.round(v * 50);
    const k = 1 + (hash(id, q(n.x) * 131 + q(n.y), q(n.z), 5) - 0.5) * rough;
    normals.setXYZ(i, n.x, n.y, n.z); // 둥근 법선을 남겨 잎 뭉치가 부드럽게 빛난다
    pos.setXYZ(i, n.x * k * r[0] + at[0], n.y * k * r[1] + at[1], n.z * k * r[2] + at[2]);
  }
  return g;
}

const BARK: RGB = [0.16, 0.085, 0.055];
const NEEDLE: RGB = [0.085, 0.12, 0.04];
const CYPRESS: RGB = [0.05, 0.085, 0.035];
const BUSH: RGB = [0.15, 0.15, 0.05];

function trunk(h: number, r0: number, r1: number, lean: number, sides: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r1, r0, h, sides, 1, true).translate(0, h / 2, 0);
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) pos.setX(i, pos.getX(i) + (pos.getY(i) / h) ** 2 * lean);
  return painted(g, BARK);
}

/** 바닷가 소나무: 휜 줄기 위에 납작한 잎 뭉치 */
function pine(far: boolean): THREE.BufferGeometry {
  if (far) return mergeGeometries([trunk(6, 0.25, 0.15, 0.7, 3), painted(blob(3, 1, 0.5, [3, 1.5, 2.8], [0.5, 6.6, 0]), NEEDLE, 0.6)]);
  return mergeGeometries([
    trunk(6.6, 0.3, 0.12, 0.9, 6),
    painted(blob(1, 1, 0.55, [2.5, 0.95, 2.3], [0.9, 7.5, 0.1]), NEEDLE, 0.55),
    painted(blob(2, 1, 0.55, [2.1, 0.8, 1.9], [-0.9, 6.3, 0.9]), NEEDLE, 0.55),
    painted(blob(4, 1, 0.55, [1.9, 0.75, 1.9], [1.5, 5.8, -1.1]), NEEDLE, 0.55),
    painted(blob(5, 1, 0.55, [1.4, 0.55, 1.4], [-0.6, 5.0, -1.2]), NEEDLE, 0.55),
  ]);
}

function cypress(far: boolean): THREE.BufferGeometry {
  return mergeGeometries([
    trunk(1.4, 0.2, 0.15, 0, far ? 3 : 5),
    painted(blob(6, far ? 1 : 2, 0.3, [1.05, 4.6, 1.05], [0, 5.2, 0]), CYPRESS, 0.5),
  ]);
}

function rail(): THREE.BufferGeometry {
  // 길이 1 짜리. 청크가 실제 조각 길이(약 4m)로 늘린다
  const steel: RGB = [0.42, 0.42, 0.44];
  return mergeGeometries([
    painted(new THREE.BoxGeometry(0.05, 0.13, 1.01).translate(0, 0.74, 0.5), steel),
    painted(new THREE.BoxGeometry(0.03, 0.1, 1.01).translate(-0.04, 0.63, 0.5), [0.3, 0.29, 0.29]),
    painted(new THREE.BoxGeometry(0.05, 0.13, 1.01).translate(0, 0.52, 0.5), steel),
    painted(new THREE.BoxGeometry(0.11, 1.2, 0.03).translate(-0.1, 0.15, 0.03), [0.32, 0.3, 0.3]),
  ]);
}

/** 전봇대 사이의 전깃줄. 길이 1 짜리를 청크가 간격에 맞춰 늘린다. 걸리는 자리는 assets/blender/roadside.py 와 같다 */
function wires(): THREE.BufferGeometry {
  const lines = [[-0.95, 9.485, 0.5, 0.011], [-0.35, 9.485, 0.55, 0.011], [0.95, 9.485, 0.5, 0.011], [-0.19, 6.6, 0.8, 0.02]] as const;
  const STEPS = 14;
  const pos: number[] = [];
  const nor: number[] = [];
  const thick: number[] = [];
  const idx: number[] = [];
  for (const [x, y, sag, r] of lines) {
    const base = pos.length / 3;
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS;
      for (let k = 0; k < 3; k++) {
        const a = (k / 3) * Math.PI * 2;
        pos.push(x + Math.cos(a) * r, y - sag * 4 * t * (1 - t) + Math.sin(a) * r, t);
        nor.push(Math.cos(a), Math.sin(a), 0);
        thick.push(r);
        if (i === STEPS) continue;
        const p = base + i * 3 + k;
        const q = base + i * 3 + ((k + 1) % 3);
        idx.push(p, q, p + 3, q, q + 3, p + 3);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('thick', new THREE.Float32BufferAttribute(thick, 1));
  g.setIndex(idx);
  return g;
}

/** 압축을 위해 정수로 줄여 둔 위치와 법선을 원래 크기로 편다 */
export function unpack(o: THREE.Mesh): THREE.BufferGeometry {
  const g = (o.geometry as THREE.BufferGeometry).clone();
  for (const key of ['position', 'normal']) {
    const a = g.getAttribute(key);
    const out = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) out.set([a.getX(i), a.getY(i), a.getZ(i)], i * 3);
    g.setAttribute(key, new THREE.BufferAttribute(out, 3));
  }
  return g.applyMatrix4(o.matrixWorld);
}

export type GrassShapes = [near: THREE.BufferGeometry, mid: THREE.BufferGeometry, far: THREE.BufferGeometry];

/** nature.glb 의 모델들: 나무, 덤불, 바위, 절벽, 먼 나무 그림, 풀. 빠진 것은 임시 모형으로 남는다 */
export function natureProps(model: THREE.Group): { props: Partial<Record<PropKind, PropModel>>; grass: GrassShapes | null; slope: RoadTextures | null } {
  model.updateMatrixWorld(true);
  const mesh = (name: string): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null => {
    const o = model.getObjectByName(name);
    return o instanceof THREE.Mesh ? o : null;
  };
  const cheap = new Map<THREE.Material, THREE.Material>();
  const made = new Map<THREE.Material, THREE.Material>();
  const use = (m: THREE.MeshStandardMaterial, make: (m: THREE.MeshStandardMaterial) => THREE.Material) => {
    let out = made.get(m);
    if (!out) made.set(m, (out = make(m)));
    return out;
  };
  const props: Partial<Record<PropKind, PropModel>> = {};
  for (const [kinds, make] of [[[...TREES, ...BUSHES], foliageMaterial], [[...ROCKS, ...CLIFFS], stoneMaterial]] as const) {
    for (const kind of kinds) {
      const [near, mid, far] = ['', '_mid', '_far'].map((k) => mesh(kind + k));
      if (!near || !mid || !far) continue;
      const shadow = mesh(`${kind}_shadow`);
      let light = cheap.get(near.material);
      if (!light && make === foliageMaterial) cheap.set(near.material, (light = plainFoliage(near.material)));
      props[kind] = { near: unpack(near), mid: unpack(mid), far: unpack(far), material: use(near.material, make), ...(light && { cheap: light }), ...(shadow && { shadow: unpack(shadow) }) };
    }
  }
  const board = mesh('billboard');
  if (board) {
    const g = unpack(board);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 5, 0), 7.5); // 셰이더가 나무 크기로 늘린다
    props.forest = { near: g, far: g, material: billboardMaterial(board.material) };
  }
  const slope = mesh('ground')?.material;
  const blades = ['grass', 'grass_mid', 'grass_far'].map((k) => mesh(k));
  return { props, slope: slope?.map && slope.normalMap ? { color: slope.map, normal: slope.normalMap } : null, grass: blades.every((b) => b !== null) ? (blades.map((b) => unpack(b!)) as GrassShapes) : null };
}

const ROADSIDE = ['rail', 'rail_a', 'rail_b', 'marker', 'lamp', 'pole', 'sign_left', 'sign_right', 'sign_rock', 'chev_left', 'chev_right'] as const;
type RoadsideKind = (typeof ROADSIDE)[number];

/** roadside.glb 의 모델들. 하나라도 빠졌으면 그것만 임시 모형으로 남는다 */
export function roadsideProps(model: THREE.Group): { props: Partial<Record<RoadsideKind, PropModel>>; asphalt: RoadTextures | null } {
  model.updateMatrixWorld(true);
  let material: THREE.Material | null = null;
  const shape = (name: string): THREE.BufferGeometry | null => {
    const o = model.getObjectByName(name);
    if (!(o instanceof THREE.Mesh)) return null;
    material ??= roadsideMaterial(o.material as THREE.MeshStandardMaterial);
    const g = unpack(o);
    // 가드레일은 4m 로 만들었다. 게임은 길이 1 짜리를 늘려 쓴다
    return name.startsWith('rail') && !/_[ab]/.test(name) ? unstretch(g) : g;
  };
  const props: Partial<Record<RoadsideKind, PropModel>> = {};
  for (const kind of ROADSIDE) {
    const near = shape(kind);
    const far = shape(`${kind}_far`) ?? near;
    if (near && far && material) props[kind] = { near, mid: far, far, material };
  }
  const road = model.getObjectByName('asphalt');
  const m = road instanceof THREE.Mesh ? (road.material as THREE.MeshStandardMaterial) : null;
  return { props, asphalt: m?.map && m.normalMap ? { color: m.map, normal: m.normalMap } : null };
}

function unstretch(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) pos.setZ(i, pos.getZ(i) / 4);
  // 늘릴 때 법선은 그래픽카드가 역으로 바꿔 주므로, 여기서는 그 반대로 바꿔 둔다
  const nor = g.getAttribute('normal');
  const n = new THREE.Vector3();
  for (let i = 0; i < nor.count; i++) {
    n.set(nor.getX(i), nor.getY(i), nor.getZ(i) * 4).normalize();
    nor.setXYZ(i, n.x, n.y, n.z);
  }
  return g;
}

export function createProps(): Record<PropKind, PropModel> {
  const leaf = leafMaterial();
  const tree = (near: THREE.BufferGeometry, far: THREE.BufferGeometry): PropModel => ({ near, mid: far, far, material: leaf });
  const stone = inAir(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, flatShading: true }));
  const metal = inAir(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.7 }));
  const post = inAir(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }));
  const same = (g: THREE.BufferGeometry, material: THREE.Material): PropModel => ({ near: g, far: g, material });
  const board = <K extends PropKind>(kind: K, y: number, w: number) => ({
    [kind]: same(mergeGeometries([
      painted(new THREE.CylinderGeometry(0.03, 0.03, y + 0.4, 6).translate(0, y / 2 - 0.2, 0.05), [0.35, 0.35, 0.36]),
      painted(new THREE.BoxGeometry(w, 0.75, 0.02).translate(0, y, 0), [0.75, 0.4, 0.04]),
    ]), post),
  }) as Record<K, PropModel>;
  return {
    ...Object.fromEntries(TREES.map((k) => [k, k === 'cypress' ? tree(cypress(false), cypress(true)) : tree(pine(false), pine(true))])) as Record<(typeof TREES)[number], PropModel>,
    forest: same(pine(true), leafMaterial(true)),
    ...Object.fromEntries(BUSHES.map((k) => [k, same(painted(blob(7, 1, 0.6, [1.1, 0.85, 1.1], [0, 0.4, 0]), BUSH, 0.6), leaf)])) as Record<(typeof BUSHES)[number], PropModel>,
    ...Object.fromEntries(ROCKS.map((k) => [k, same(painted(blob(8, 1, 0.6, [1, 0.9, 1], [0, 0.3, 0]), [0.26, 0.18, 0.14], 0.3), stone)])) as Record<(typeof ROCKS)[number], PropModel>,
    ...Object.fromEntries(CLIFFS.map((k) => [k, same(painted(blob(9, 2, 0.3, [4.5, 4, 2], [0, 2, -1]), [0.26, 0.18, 0.14], 0.3), stone)])) as Record<(typeof CLIFFS)[number], PropModel>,
    rail: same(rail(), metal),
    rail_a: same(new THREE.BufferGeometry(), metal),
    rail_b: same(rail().scale(1, 1, 0.01), metal),
    wire: { ...same(wires(), wireMaterial()), thin: true },
    lamp: same(mergeGeometries([
      painted(new THREE.CylinderGeometry(0.05, 0.09, 8, 6).translate(0, 3.8, 0), [0.3, 0.3, 0.32]),
      painted(new THREE.BoxGeometry(2.4, 0.08, 0.08).translate(-1.2, 7.8, 0), [0.3, 0.3, 0.32]),
      painted(new THREE.BoxGeometry(0.6, 0.1, 0.25).translate(-2.3, 7.75, 0), [0.8, 0.75, 0.6]),
    ]), post),
    pole: same(mergeGeometries([
      painted(new THREE.CylinderGeometry(0.1, 0.17, 10.4, 7).translate(0, 4.8, 0), [0.27, 0.26, 0.24]),
      painted(new THREE.BoxGeometry(2.1, 0.08, 0.08).translate(0, 9.15, -0.13), [0.3, 0.3, 0.32]),
      painted(new THREE.BoxGeometry(1.3, 0.08, 0.08).translate(0, 8.3, -0.13), [0.3, 0.3, 0.32]),
    ]), post),
    ...board('sign_left', 2.45, 0.8), ...board('sign_right', 2.45, 0.8), ...board('sign_rock', 2.45, 0.8),
    ...board('chev_left', 1.45, 0.6), ...board('chev_right', 1.45, 0.6),
    marker: same(mergeGeometries([
      painted(new THREE.BoxGeometry(0.13, 1, 0.1).translate(0, 0.5, 0), [0.8, 0.77, 0.72]),
      painted(new THREE.BoxGeometry(0.135, 0.14, 0.105).translate(0, 0.82, 0), [0.9, 0.25, 0.04]),
    ]), post),
  };
}
