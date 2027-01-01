import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clamp, smoothstep } from '../core/math';
import type { Plant, PropKind } from './gen/chunk';
import { inAir } from './atmosphere';
import type { PropModel } from './props';

const FALLING = 14; // 동시에 쓰러지는 나무
const STUMPS = 400; // 그루터기가 이보다 많아지면 오래된 것부터 사라진다
const REST = 4; // 쓰러진 뒤 이만큼 있다가
const SINK = 1.6; // 이 시간 동안 땅으로 꺼진다

interface Fall {
  plant: Plant;
  dirX: number;
  dirZ: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  angle: number;
  spin: number;
  /** 누웠을 때의 각도. 땅 기울기에 맞춘다 */
  flat: number;
  age: number;
}

/** 차가 부순 나무: 쓰러지는 몸통과 남은 그루터기 */
export class Wreckage {
  readonly group = new THREE.Group();
  private readonly falls: Fall[] = [];
  private readonly meshes: Record<'pine' | 'cypress', THREE.InstancedMesh>;
  private readonly stumps: THREE.InstancedMesh;
  private readonly stumpAt: { x: number; y: number; z: number; s: number; rot: number }[] = [];
  private nextStump = 0;
  private ox = 0;
  private oz = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly turn = new THREE.Quaternion();
  private readonly axis = new THREE.Vector3();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly tint = new THREE.Color();

  constructor(props: Record<PropKind, PropModel>) {
    const make = (kind: 'pine' | 'cypress') => {
      const mesh = new THREE.InstancedMesh(props[kind].near, props[kind].material, FALLING);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(FALLING * 3).fill(1), 3);
      return mesh;
    };
    this.meshes = { pine: make('pine'), cypress: make('cypress') };

    const paint = (g: THREE.BufferGeometry, r: number, gr: number, b: number) => {
      const n = g.getAttribute('position').count;
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(Array.from({ length: n }, () => [r, gr, b]).flat()), 3));
      return g;
    };
    const wood = mergeGeometries([
      paint(new THREE.CylinderGeometry(0.27, 0.34, 0.6, 9, 1, true).translate(0, 0.2, 0), 0.16, 0.085, 0.055),
      paint(new THREE.CircleGeometry(0.27, 9).rotateX(-Math.PI / 2).translate(0, 0.5, 0), 0.5, 0.3, 0.15),
      paint(new THREE.ConeGeometry(0.1, 0.35, 5).translate(0.12, 0.62, 0.05), 0.45, 0.26, 0.13),
      paint(new THREE.ConeGeometry(0.07, 0.25, 5).translate(-0.1, 0.58, -0.09), 0.45, 0.26, 0.13),
    ]);
    this.stumps = new THREE.InstancedMesh(wood, inAir(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 })), STUMPS);
    for (const mesh of [this.meshes.pine, this.meshes.cypress, this.stumps]) {
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
    }
  }

  clear(): void {
    this.falls.length = this.stumpAt.length = this.nextStump = 0;
    this.stumps.count = 0;
  }

  setOrigin(x: number, z: number): void {
    this.ox = x;
    this.oz = z;
    this.drawStumps();
  }

  /** v 는 차의 속도. floor 는 땅 높이 */
  add(plant: Plant, vx: number, vz: number, floor: (x: number, z: number) => number): void {
    const speed = Math.hypot(vx, vz) || 1;
    const dirX = vx / speed;
    const dirZ = vz / speed;
    const base = floor(plant.x, plant.z);
    const reach = 5 * plant.sy;
    const slope = Math.atan2(floor(plant.x + dirX * reach, plant.z + dirZ * reach) - base, reach);
    if (this.falls.length >= FALLING) this.falls.shift();
    this.falls.push({
      plant, dirX, dirZ, x: plant.x, y: plant.y + 0.45, z: plant.z,
      vx: vx * 0.35, vz: vz * 0.35, vy: 1.5 + speed * 0.05,
      angle: 0.05, spin: clamp(speed / 22, 0.6, 2.4), flat: Math.PI / 2 - 0.1 - slope, age: 0,
    });
    this.stumpAt[this.nextStump++ % STUMPS] = { x: plant.x, y: plant.y, z: plant.z, s: plant.sx, rot: plant.rot };
    this.drawStumps();
  }

  private drawStumps(): void {
    this.stumpAt.forEach((t, i) => {
      this.m.compose(this.p.set(t.x - this.ox, t.y, t.z - this.oz), this.q.setFromAxisAngle(this.axis.set(0, 1, 0), t.rot), this.s.setScalar(t.s));
      this.stumps.setMatrixAt(i, this.m);
    });
    this.stumps.count = this.stumpAt.length;
    this.stumps.instanceMatrix.needsUpdate = true;
  }

  update(dt: number, floor: (x: number, z: number) => number): void {
    const count = { pine: 0, cypress: 0 };
    for (let i = this.falls.length - 1; i >= 0; i--) if (this.falls[i]!.age > REST + SINK) this.falls.splice(i, 1);
    for (const f of this.falls) {
      f.age += dt;
      f.vy -= 14 * dt;
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.z += f.vz * dt;
      const ground = floor(f.x, f.z) + 0.2;
      if (f.y < ground) {
        f.y = ground;
        f.vy = Math.max(0, f.vy * -0.2);
        const rub = Math.exp(-5 * dt);
        f.vx *= rub;
        f.vz *= rub;
      }
      // 기울수록 빨리 넘어가고, 땅에 닿으면 살짝 튄다
      f.spin += Math.sin(Math.min(f.angle, 1.5)) * 3.2 * dt;
      f.angle += f.spin * dt;
      if (f.angle > f.flat) {
        f.angle = f.flat;
        f.spin *= -0.22;
      }
      const sink = smoothstep(REST, REST + SINK, f.age);
      const kind = f.plant.kind as 'pine' | 'cypress';
      const mesh = this.meshes[kind];
      const n = count[kind]++;
      this.axis.set(f.dirZ, 0, -f.dirX);
      this.q.setFromAxisAngle(this.axis, f.angle).multiply(this.turn.setFromAxisAngle(this.p.set(0, 1, 0), f.plant.rot));
      this.s.set(f.plant.sx, f.plant.sy, f.plant.sz);
      mesh.setMatrixAt(n, this.m.compose(this.p.set(f.x - this.ox, f.y - sink * 4, f.z - this.oz), this.q, this.s));
      mesh.setColorAt(n, this.tint.setScalar(f.plant.tint));
    }
    for (const kind of ['pine', 'cypress'] as const) {
      const mesh = this.meshes[kind];
      mesh.count = count[kind];
      if (!count[kind]) continue;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
  }
}
