import * as THREE from 'three';
import type { Tuning } from '../config/tuning';
import { BoostFx } from '../fx/boostFx';
import type { Rival } from '../modes/field';
import { inAir, underLamps } from '../world/atmosphere';
import { CarMotion } from './carMotion';
import { underShadow } from './carModel';
import { createCar, interpolateCar } from './physics';

const MAX = 11;
const NEAR = 50; // 이보다 가까우면 자세한 모델
const SHADE = 160; // 차 밑 그늘을 그리는 거리
const FAR = 1900; // 이보다 멀면 그리지 않는다
/** 모델 속 바퀴의 자리 (assets/blender/car.py) */
const HUBS = [[0.815, 1.3], [-0.815, 1.3], [0.815, -1.3], [-0.815, -1.3]] as const;
const HUB_Y = 0.34;
const BRAKING = 6; // 브레이크를 밟으면 후미등이 몇 배 밝아지는지

type Level = 'near' | 'far';
interface Layer { mesh: THREE.InstancedMesh; kind: 'paint' | 'brake' | 'wheel' | 'body' }

/** 구운 그림에는 빨강과 먼지가 섞여 있다. 먼지는 두고 빨강만 차마다 다른 색으로 바꾼다 */
function repaint(m: THREE.Material): void {
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = function (s, r) {
    prev.call(this, s, r);
    s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `
      float dust = clamp((diffuseColor.g - 0.022) / 0.093, 0.0, 1.0);
      diffuseColor.rgb = mix(vColor.rgb, vec3(0.17, 0.115, 0.08), dust);`);
  };
  m.customProgramCacheKey = () => 'rival-paint';
}

/** 후미등은 차마다 밝기만 다르다 */
function relight(m: THREE.Material): void {
  const prev = m.onBeforeCompile;
  m.onBeforeCompile = function (s, r) {
    prev.call(this, s, r);
    s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', '').replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance *= vColor.r;');
  };
  m.customProgramCacheKey = () => 'rival-brake';
}

/** 상대 차들. 부품마다 한 번에 몰아 그려서 11대여도 그리는 횟수가 늘지 않는다 */
export class Fleet {
  readonly group = new THREE.Group();
  /** 카메라에 가까운 차들. 움직임 번짐에서 뺀다 */
  readonly close: THREE.Matrix4[] = [];
  private layers: Record<Level, Layer[]> = { near: [], far: [] };
  private readonly shade: THREE.InstancedMesh;
  private motions = new WeakMap<Rival, { motion: CarMotion; shown: ReturnType<typeof createCar>; fx: BoostFx; body: THREE.Matrix4; }>();
  private readonly fx: BoostFx[] = Array.from({ length: MAX }, () => new BoostFx());
  private readonly root = new THREE.Matrix4();
  private readonly part = new THREE.Matrix4();
  private readonly at = new THREE.Vector3();
  private readonly ahead = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly euler = new THREE.Euler();
  private readonly quat = new THREE.Quaternion();
  private readonly color = new THREE.Color();
  private readonly flip = new THREE.Matrix4().makeRotationY(Math.PI);

  constructor() {
    const plane = underShadow();
    this.shade = new THREE.InstancedMesh(plane.geometry, plane.material, MAX);
    this.shade.frustumCulled = false;
    this.shade.renderOrder = plane.renderOrder;
    this.group.add(this.shade, ...this.fx.map((f) => f.group));
    this.group.visible = false;
  }

  get ready(): boolean {
    return this.layers.near.length > 0;
  }

  /** model 은 rivals.glb, car 는 재질을 같이 쓸 내 차 */
  use(model: THREE.Object3D, car: THREE.Object3D): void {
    const materials = new Map<string, THREE.Material>();
    car.traverse((o) => { if (o instanceof THREE.Mesh && !Array.isArray(o.material)) materials.set((o.material as THREE.Material).name, o.material); });
    const made = new Map<string, THREE.Material>();
    const material = (name: string) => {
      let m = made.get(name);
      if (m) return m;
      const from = materials.get(name);
      if (!from) throw new Error(`상대 차에 쓸 재질 "${name}" 이 없음`);
      m = from.clone(); // 그림은 내 차와 같은 것을 가리킨다
      m.userData = {};
      if (name === 'paint') repaint(m);
      if (name === 'light_rear') {
        (m as THREE.MeshStandardMaterial).emissiveIntensity = 5;
        relight(m);
      }
      underLamps(inAir(m));
      made.set(name, m);
      return m;
    };
    const layers: Record<Level, Layer[]> = { near: [], far: [] };
    model.updateMatrixWorld(true);
    model.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const level = o.name.startsWith('near_') ? 'near' : 'far';
      const name = o.name.replace(/^(near|far)_/, '');
      const kind = name === 'paint' ? 'paint' : name === 'brake_light' ? 'brake' : name === 'wheel' ? 'wheel' : 'body';
      const geometry = (o.geometry as THREE.BufferGeometry).clone();
      // 압축된 정수 좌표는 1 을 넘으면 잘리므로 풀어서 제 크기로 바꾼다
      for (const key of ['position', 'normal']) {
        const a = geometry.getAttribute(key);
        const flat = new Float32Array(a.count * 3);
        for (let i = 0; i < a.count; i++) flat.set([a.getX(i), a.getY(i), a.getZ(i)], i * 3);
        geometry.setAttribute(key, new THREE.BufferAttribute(flat, 3));
      }
      geometry.applyMatrix4(o.matrixWorld);
      const mesh = new THREE.InstancedMesh(geometry, material((o.material as THREE.Material).name), MAX * (kind === 'wheel' ? 4 : 1));
      if (kind === 'paint' || kind === 'brake') mesh.setColorAt(0, this.color.set(1, 1, 1));
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      mesh.castShadow = kind === 'paint' || kind === 'wheel';
      mesh.count = 0;
      layers[level].push({ mesh, kind });
    });
    if (layers.near.length !== 7 || layers.far.length !== 6) throw new Error('상대 차 모델에 빠진 부품이 있음');
    this.layers = layers;
    this.group.add(...[...layers.near, ...layers.far].map((l) => l.mesh));
  }

  shift(dx: number, dz: number): void {
    for (const f of this.fx) f.shift(dx, dz);
  }

  /** alpha 는 직전과 지금 물리 상태 사이의 어디쯤인지 */
  update(rivals: readonly Rival[], alpha: number, origin: { x: number; z: number }, camera: THREE.Camera, t: Tuning, dt: number): void {
    this.close.length = 0;
    this.group.visible = rivals.length > 0 && this.ready;
    if (!this.group.visible) return;
    const used = new Set<BoostFx>();
    const counts = { near: 0, far: 0 };
    let shades = 0;
    camera.getWorldDirection(this.ahead);
    const near: { far: number; root: THREE.Matrix4 }[] = [];
    rivals.forEach((r, i) => {
      let m = this.motions.get(r);
      if (!m) {
        m = { motion: new CarMotion(), shown: createCar(), fx: this.fx[i]!, body: new THREE.Matrix4() };
        m.motion.update(r.car, t, 1);
        m.fx.breakTrail();
        this.motions.set(r, m);
      }
      used.add(m.fx);
      const { motion, shown, body } = m;
      interpolateCar(shown, r.before, r.car, alpha);
      motion.update(shown, t, dt);
      this.at.set(shown.x - origin.x, shown.y, shown.z - origin.z);
      const root = this.root.compose(this.at, motion.turn, this.one);
      body.copy(root).multiply(this.part.makeRotationFromEuler(this.euler.set(motion.pitch, 0, motion.roll, 'XYZ')));
      m.fx.update(shown.boost > 0, body, camera, dt);

      this.at.sub(camera.position);
      const far = this.at.length();
      // 뒤에 있는 차는 그리지 않는다
      if (far > FAR || this.at.dot(this.ahead) < -12) return;
      if (far < 90) near.push({ far, root: root.clone() });
      if (far < SHADE && shown.grounded) this.shade.setMatrixAt(shades++, root);
      const level: Level = far < NEAR ? 'near' : 'far';
      const n = counts[level]++;
      for (const { mesh, kind } of this.layers[level]) {
        if (kind === 'wheel') {
          HUBS.forEach(([x, z], w) => {
            this.quat.setFromEuler(this.euler.set(shown.wheelSpin, w < 2 ? motion.front : 0, 0, 'YXZ'));
            this.part.compose(this.at.set(x, HUB_Y, z), this.quat, this.one);
            if (x < 0) this.part.multiply(this.flip);
            mesh.setMatrixAt(n * 4 + w, this.part.premultiply(root));
          });
          continue;
        }
        mesh.setMatrixAt(n, body);
        if (kind === 'paint') mesh.setColorAt(n, this.color.setRGB(...r.color));
        if (kind === 'brake') mesh.setColorAt(n, this.color.setScalar(r.braking ? BRAKING : 1));
      }
    });
    // 나간 차의 불꽃은 끈다
    for (const f of this.fx) if (!used.has(f)) f.group.visible = false;
    near.sort((a, b) => a.far - b.far);
    for (const n of near) this.close.push(n.root);
    for (const level of ['near', 'far'] as const) for (const { mesh, kind } of this.layers[level]) {
      mesh.count = counts[level] * (kind === 'wheel' ? 4 : 1);
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    this.shade.count = shades;
    this.shade.visible = shades > 0;
    this.shade.instanceMatrix.needsUpdate = true;
  }
}
