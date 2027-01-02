import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RACE } from '../config/race';
import { stream } from '../core/random';
import type { CarState } from '../vehicle/physics';
import { inAir } from './atmosphere';
import type { Course } from './gen/course';
import { TAPER, WARN, extrasOf, shutAt, type Works } from './gen/extras';
import { bankOf } from './gen/road';
import { EDGE_LINE, RAIL_D } from './gen/width';
import { painted, type RGB } from './props';

const ORANGE: RGB = [0.9, 0.2, 0.03];
const WHITE: RGB = [0.82, 0.8, 0.76];
const DARK: RGB = [0.04, 0.04, 0.045];
const LIT: RGB = [5, 2.6, 0.35]; // 스스로 빛나는 화살표
const PAD_BASE: RGB = [0.01, 0.1, 0.14];
const PAD_LIGHT: RGB = [0.25, 2.3, 2.9];
const CONES = 360; // 가장 긴 코스의 공사 구간까지 들어간다
const CONE_STEP = 20; // 예고 구간의 라바콘 간격

export interface Placed { object: THREE.Object3D; x: number; z: number }

/** 길을 따라 z 만큼 간 곳에서 왼쪽으로 d 떨어진 자리와 높이 */
function onRoad(course: Course, z: number, d: number): { x: number; y: number; z: number; heading: number } {
  const { road } = course;
  const h = road.nearest(road.xAt(z), z, 5)!;
  return { x: h.x + Math.cos(h.heading) * d, y: h.y - bankOf(h.curvature) * d, z: h.z - Math.sin(h.heading) * d, heading: h.heading };
}

const solid = inAir(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }));
/** 밤에도 보이게 스스로 빛나는 것 */
const glow = inAir(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }));
const glowBoth = inAir(new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
const haze = inAir(new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));

/** 꼭짓점 넷으로 된 조각들을 모은다. 자리는 at 을 뺀 값 */
class Quads {
  private readonly pos: number[] = [];
  private readonly col: number[] = [];
  add(points: readonly (readonly [number, number, number])[], colors: readonly RGB[]): void {
    for (const i of [0, 1, 2, 2, 1, 3]) {
      this.pos.push(...points[i]!);
      this.col.push(...colors[i % colors.length]!);
    }
  }
  mesh(material: THREE.Material): THREE.Mesh {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeVertexNormals();
    return new THREE.Mesh(g, material);
  }
}

/** 충전 발판: 앞을 가리키는 화살표 셋과, 멀리서도 보이는 낮은 빛의 막 */
function pad(course: Course, z: number, d: number): Placed {
  const at = onRoad(course, z, d);
  const { halfWidth: w, halfLength: l } = RACE.pad;
  const cos = Math.cos(at.heading);
  const sin = Math.sin(at.heading);
  /** a 는 앞으로, b 는 왼쪽으로 */
  const point = (a: number, b: number, up: number): [number, number, number] => {
    const px = at.x + sin * a + cos * b;
    const pz = at.z + cos * a - sin * b;
    const h = course.road.nearest(px, pz, 16)!;
    return [px - at.x, h.y - bankOf(h.curvature) * h.d + up, pz - at.z];
  };
  const floor = new Quads();
  for (let a = -l; a < l - 0.01; a += l / 2) floor.add([point(a, -w, 0.025), point(a, w, 0.025), point(a + l / 2, -w, 0.025), point(a + l / 2, w, 0.025)], [PAD_BASE]);
  for (const from of [-l + 0.3, -l + 2.5, -l + 4.7]) for (const side of [-1, 1]) {
    const [outer, inner] = side < 0 ? [-w + 0.2, 0] : [0, w - 0.2];
    const start = (b: number) => from + (1 - Math.abs(b) / w) * 1.2;
    floor.add([point(start(outer), outer, 0.035), point(start(inner), inner, 0.035), point(start(outer) + 0.7, outer, 0.035), point(start(inner) + 0.7, inner, 0.035)], [PAD_LIGHT]);
  }
  const walls = new Quads();
  const low: RGB = [0.08, 0.8, 1.05];
  const none: RGB = [0, 0, 0];
  const wall = (a0: number, b0: number, a1: number, b1: number) => walls.add([point(a0, b0, 0), point(a1, b1, 0), point(a0, b0, 2.2), point(a1, b1, 2.2)], [low, low, none, none]);
  wall(-l, -w, l, -w);
  wall(-l, w, l, w);
  const object = new THREE.Group();
  const light = walls.mesh(haze);
  light.renderOrder = 3;
  object.add(floor.mesh(glow), light);
  return { object, x: at.x, z: at.z };
}

function signBoard(text: string, note: string): THREE.Mesh {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 288;
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#f28a12';
  c.fillRect(0, 0, 512, 288);
  c.strokeStyle = '#1a1208';
  c.lineWidth = 12;
  c.strokeRect(14, 14, 484, 260);
  c.fillStyle = '#1a1208';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.font = '800 104px sans-serif';
  c.fillText(text, 256, 108, 450);
  c.font = '700 60px sans-serif';
  c.fillText(note, 256, 212, 450);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const material = inAir(new THREE.MeshStandardMaterial({ map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.3, roughness: 0.6 }));
  return new THREE.Mesh(new THREE.PlaneGeometry(3.6, 2.02), material);
}

/** 공사 구간 하나: 막은 선을 따라 선 방벽, 불이 켜진 화살표판, 예고 표지판 */
function worksAt(course: Course, w: Works): Placed[] {
  const out: Placed[] = [];
  const { road } = course;
  const edge = (z: number) => shutAt(road, z, RAIL_D)?.edge ?? RAIL_D;
  const first = onRoad(course, w.from, 0);
  const parts: THREE.BufferGeometry[] = [];
  const box = (size: RGB, at: RGB, color: RGB, m: THREE.Matrix4) => parts.push(painted(new THREE.BoxGeometry(...size).translate(...at), color).applyMatrix4(m));
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const spot = (z: number, v: THREE.Vector3) => {
    const p = onRoad(course, z, w.side * (edge(z) + 0.3));
    return v.set(p.x - first.x, p.y, p.z - first.z);
  };
  let n = 0;
  for (let z = w.from + 3; z + 2 < w.to - 2; z += 2) {
    spot(z, a);
    spot(z + 2, b);
    const m = new THREE.Matrix4().lookAt(b, a, new THREE.Vector3(0, 1, 0)).setPosition(a.clone().add(b).multiplyScalar(0.5));
    const long = a.distanceTo(b);
    const color = n++ % 2 ? WHITE : ORANGE;
    box([0.5, 0.34, long * 0.98], [0, 0.17, 0], color, m);
    box([0.28, 0.62, long * 0.98], [0, 0.62, 0], color, m);
  }
  const barrier = new THREE.Mesh(mergeGeometries(parts), solid);
  barrier.castShadow = true;
  out.push({ object: barrier, x: first.x, z: first.z });

  // 화살표판: 비켜야 할 쪽을 가리킨다
  for (const k of [0.55, 1.05]) {
    const z = w.from + TAPER.into * k;
    const p = onRoad(course, z, w.side * (edge(z) + 1.9));
    const g = new THREE.Group();
    const box2 = (size: RGB, at: RGB, color: RGB) => painted(new THREE.BoxGeometry(...size).translate(...at), color);
    g.add(new THREE.Mesh(mergeGeometries([box2([2.6, 1.5, 0.1], [0, 2, 0], DARK), box2([0.1, 1.5, 0.1], [-0.9, 0.7, 0], DARK), box2([0.1, 1.5, 0.1], [0.9, 0.7, 0], DARK)]), solid));
    const arrows = new Quads();
    for (const at of [-0.75, 0, 0.75]) for (const up of [-1, 1]) {
      // 차에서 보면 왼쪽이 +X. 화살촉은 막힌 쪽의 반대를 향한다
      const tip = at - w.side * 0.3;
      const tail = at + w.side * 0.25;
      const quad: [number, number, number][] = [[tail, 2 + up * 0.55, -0.07], [tip, 2, -0.07], [tail + 0.22, 2 + up * 0.55, -0.07], [tip + 0.22, 2, -0.07]];
      arrows.add(quad, [LIT]);
    }
    const lamp = arrows.mesh(glowBoth);
    g.add(lamp);
    g.position.y = p.y;
    g.rotation.y = p.heading;
    out.push({ object: g, x: p.x, z: p.z });
  }

  // 예고 표지판은 길 양쪽 가드레일 바깥에 세운다
  for (const ahead of [WARN, WARN / 2]) for (const side of [-1, 1]) {
    const p = onRoad(course, w.from - ahead, side * (RAIL_D + 2.2));
    const g = new THREE.Group();
    const board = signBoard(`공사 ${ahead} m`, `${w.side > 0 ? '왼쪽' : '오른쪽'} ${w.lanes}차로 막힘`);
    board.position.y = 3.1;
    board.rotation.y = Math.PI;
    g.add(board, new THREE.Mesh(mergeGeometries([-1.2, 1.2].map((x) => painted(new THREE.BoxGeometry(0.1, 6, 0.08).translate(x, 1, 0.07), DARK))), solid));
    g.position.y = p.y;
    g.rotation.y = p.heading;
    out.push({ object: g, x: p.x, z: p.z });
  }
  return out;
}

export function buildExtras(course: Course): Placed[] {
  const { works, pads } = extrasOf(course.road);
  return [...pads.map((p) => pad(course, p.z, p.d)), ...works.flatMap((w) => worksAt(course, w))];
}

interface Cone { x: number; y: number; z: number; floor: number; vx: number; vy: number; vz: number; tilt: number; spin: number; yaw: number; hit: boolean }

/** 라바콘. 차가 닿으면 튕겨 나가는 것은 보기에만 그렇고, 차는 아무 영향도 받지 않는다 */
export class Cones {
  readonly mesh: THREE.InstancedMesh;
  private cones: Cone[] = [];
  private moving = true;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly p = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);

  constructor() {
    const shape = mergeGeometries([
      painted(new THREE.BoxGeometry(0.46, 0.05, 0.46).translate(0, 0.025, 0), ORANGE),
      painted(new THREE.CylinderGeometry(0.11, 0.18, 0.3, 10).translate(0, 0.2, 0), ORANGE),
      painted(new THREE.CylinderGeometry(0.075, 0.11, 0.16, 10).translate(0, 0.43, 0), [1.5, 1.45, 1.35]),
      painted(new THREE.CylinderGeometry(0.03, 0.075, 0.24, 10).translate(0, 0.63, 0), ORANGE),
    ]).scale(1.35, 1.35, 1.35);
    this.mesh = new THREE.InstancedMesh(shape, solid, CONES);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  set(course: Course | null): void {
    this.cones = [];
    for (const w of course ? extrasOf(course.road).works : []) {
      const put = (z: number, d: number) => {
        const p = onRoad(course!, z, w.side * d);
        this.cones.push({ x: p.x, y: p.y, z: p.z, floor: p.y, vx: 0, vy: 0, vz: 0, tilt: 0, spin: 0, yaw: p.heading, hit: false });
      };
      for (let z = w.from - WARN; z < w.from; z += CONE_STEP) put(z, EDGE_LINE + 0.5);
      for (let z = w.from + 4; z < w.from + TAPER.into; z += 5) put(z, (shutAt(course!.road, z, RAIL_D)?.edge ?? RAIL_D) - 0.5);
    }
    this.cones.length = Math.min(this.cones.length, CONES);
    this.moving = true;
  }

  /** cars 의 첫 번째는 내 차. 내 차가 건드렸으면 true */
  update(cars: readonly CarState[], dt: number, ox: number, oz: number, moved: boolean): boolean {
    if (this.cones.length === 0) {
      this.mesh.count = 0;
      return false;
    }
    let mine = false;
    let busy = this.moving || moved;
    this.cones.forEach((c, i) => {
      if (!c.hit) cars.forEach((car, k) => {
        const dx = c.x - car.x;
        const dz = c.z - car.z;
        if (c.hit || Math.abs(dx) > 3 || Math.abs(dz) > 3 || Math.abs(c.y - car.y) > 1.5) return;
        const sin = Math.sin(car.heading);
        const cos = Math.cos(car.heading);
        if (Math.abs(dx * sin + dz * cos) > 2.5 || Math.abs(dx * cos - dz * sin) > 1.15) return;
        const r = stream(i, k, 11);
        c.hit = true;
        c.vx = car.vx * (0.6 + r() * 0.4) + (r() - 0.5) * 6;
        c.vz = car.vz * (0.6 + r() * 0.4) + (r() - 0.5) * 6;
        c.vy = 2 + r() * 4;
        c.spin = 6 + r() * 9;
        mine ||= k === 0;
      });
      if (!c.hit || (c.vx === 0 && c.vz === 0)) return;
      busy = true;
      c.x += c.vx * dt;
      c.z += c.vz * dt;
      c.y += c.vy * dt;
      c.vy -= 14 * dt;
      c.tilt += c.spin * dt;
      if (c.y < c.floor) {
        c.y = c.floor;
        c.vy = Math.abs(c.vy) * 0.35;
        c.vx *= 0.6;
        c.vz *= 0.6;
        c.spin *= 0.6;
        if (Math.hypot(c.vx, c.vz) < 1.5) {
          c.vx = c.vz = c.vy = 0;
          c.tilt = Math.PI / 2;
          c.y = c.floor + 0.18;
        }
      }
    });
    this.moving = false;
    if (!busy) return mine;
    this.cones.forEach((c, i) => {
      this.q.setFromEuler(this.e.set(c.tilt, c.yaw, 0, 'YXZ'));
      this.mesh.setMatrixAt(i, this.m.compose(this.p.set(c.x - ox, c.y, c.z - oz), this.q, this.one));
    });
    this.mesh.count = this.cones.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    return mine;
  }
}
