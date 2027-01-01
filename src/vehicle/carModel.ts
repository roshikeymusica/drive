import * as THREE from 'three';
import type { Tuning } from '../config/tuning';
import { inAirAll } from '../world/atmosphere';
import { DEG, clamp, damp, lerp } from '../core/math';
import { WHEEL_RADIUS, type CarState } from './physics';

/**
 * 차 모델은 이름으로만 연결된다. 나중에 GLB 로 바꿀 때도 아래 이름만 맞추면 된다.
 *   body                                   기울어지는 차체
 *   wheel_FL, wheel_FR, wheel_RL, wheel_RR  바퀴 (중심이 회전축)
 * 앞쪽이 +Z, 바닥이 y=0, 단위는 미터.
 */
const WHEELS = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'] as const;

const Y = new THREE.Vector3(0, 1, 0);

export class CarVisual {
  readonly root = new THREE.Group();
  private readonly body: THREE.Object3D;
  private readonly wheels: THREE.Object3D[];
  private readonly brakeLights: THREE.MeshStandardMaterial | null;
  private roll = 0;
  private pitch = 0;
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly normal = new THREE.Vector3();
  private readonly yaw = new THREE.Quaternion();

  constructor(model: THREE.Object3D) {
    const need = (name: string) => {
      const node = model.getObjectByName(name);
      if (!node) throw new Error(`차 모델에 "${name}" 부품이 없음`);
      return node;
    };
    this.body = need('body');
    this.wheels = WHEELS.map(need);
    for (const w of this.wheels) w.rotation.order = 'YXZ';
    const light = model.getObjectByName('brake_light');
    this.brakeLights = light instanceof THREE.Mesh ? (light.material as THREE.MeshStandardMaterial) : null;
    model.traverse((o) => {
      if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true;
    });
    inAirAll(model);
    this.root.add(model);
  }

  update(c: CarState, braking: boolean, t: Tuning, dt: number): void {
    // 땅 기울기에 맞춰 눕힌 다음 차 방향으로 돌린다
    if (c.grounded) this.normal.set(-c.gradX, 1, -c.gradZ).normalize();
    this.up.lerp(this.normal, damp(c.grounded ? 16 : 1, dt)).normalize();
    this.root.quaternion.setFromUnitVectors(Y, this.up).multiply(this.yaw.setFromAxisAngle(Y, c.heading));
    const k = damp(7, dt);
    this.roll += (clamp(c.accelLeft / 30, -1, 1) * t.bodyRoll - this.roll) * k;
    this.pitch += (clamp(-c.accelForward / 30, -1, 1) * t.bodyPitch - this.pitch) * k;
    this.body.rotation.set(this.pitch, 0, this.roll);

    // 드리프트 중에는 앞바퀴가 실제 진행 방향을 향한다(카운터 스티어)
    const normal = c.steer * lerp(30, 10, clamp(c.forwardSpeed / 50, 0, 1)) * DEG;
    const counter = clamp(-c.slip + c.steer * 8 * DEG, -40 * DEG, 40 * DEG);
    const front = lerp(normal, counter, c.driftAmount);
    this.wheels.forEach((w, i) => w.rotation.set(c.wheelSpin, i < 2 ? front : 0, 0));
    if (this.brakeLights) this.brakeLights.emissiveIntensity = braking ? 30 : 5;
  }
}

/** 옆모습 윤곽을 좌우로 늘려 입체로 만든다. (앞뒤 z, 높이 y) */
function extrudeProfile(shape: THREE.Shape, width: number, bevel: number): THREE.BufferGeometry {
  const depth = width - bevel * 2;
  const g = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3, curveSegments: 20,
  });
  g.translate(0, 0, -depth / 2);
  g.rotateY(-Math.PI / 2);
  return g;
}

/** 진짜 모델이 생기기 전까지 쓸 임시 쿠페. */
export function createPlaceholderCar(): THREE.Object3D {
  const car = new THREE.Group();
  const body = new THREE.Group();
  body.name = 'body';
  car.add(body);

  const paint = new THREE.MeshPhysicalMaterial({ color: 0xb3261a, metalness: 0.35, roughness: 0.38, clearcoat: 1, clearcoatRoughness: 0.08 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x0b0d12, metalness: 0.7, roughness: 0.12 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x17171a, roughness: 0.75 });
  const metal = new THREE.MeshStandardMaterial({ color: 0xb9bcc4, metalness: 0.9, roughness: 0.3 });
  const head = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff0d0, emissiveIntensity: 12 });
  const brake = new THREE.MeshStandardMaterial({ color: 0x660805, emissive: 0xff1a0a, emissiveIntensity: 1.2 });
  const add = (g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.position.set(x, y, z);
    body.add(mesh);
    return mesh;
  };

  const axle = 1.3;
  const arch = 0.4;
  const s = new THREE.Shape();
  s.moveTo(-2.1, 0.3);
  s.lineTo(-axle - arch, 0.3);
  s.absarc(-axle, 0.3, arch, Math.PI, 0, true);
  s.lineTo(axle - arch, 0.24);
  s.absarc(axle, 0.3, arch, Math.PI, 0, true);
  s.lineTo(2.12, 0.28);
  s.quadraticCurveTo(2.22, 0.5, 2.05, 0.6);
  s.quadraticCurveTo(1.4, 0.8, 0.75, 0.84);
  s.lineTo(-1.5, 0.9);
  s.lineTo(-2.08, 0.9);
  s.quadraticCurveTo(-2.2, 0.6, -2.1, 0.3);
  add(extrudeProfile(s, 1.84, 0.06), paint);

  const cabin = (inset: number, top: number) => {
    const p = new THREE.Shape();
    p.moveTo(0.95 - inset, 0.8);
    p.quadraticCurveTo(0.45, 1.1, 0.02, top);
    p.quadraticCurveTo(-0.5, top + 0.05, -0.85, top - 0.04);
    p.quadraticCurveTo(-1.35, 1.08, -1.75 + inset, 0.86);
    p.closePath();
    return p;
  };
  const narrowTop = (g: THREE.BufferGeometry) => {
    const pos = g.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      pos.setX(i, pos.getX(i) * lerp(1, 0.76, clamp((pos.getY(i) - 0.82) / 0.45, 0, 1)));
    }
    g.computeVertexNormals();
    return g;
  };
  add(narrowTop(extrudeProfile(cabin(0, 1.24), 1.6, 0.04)), glass);
  // 지붕과 그 뒤로 이어지는 기둥
  const roof = new THREE.Shape();
  roof.moveTo(0.06, 1.255);
  roof.quadraticCurveTo(-0.45, 1.315, -0.9, 1.23);
  roof.lineTo(-0.88, 1.2);
  roof.lineTo(0.06, 1.2);
  roof.closePath();
  add(extrudeProfile(roof, 1.24, 0.03), paint);

  add(new THREE.BoxGeometry(1.7, 0.16, 0.1), dark, 0, 0.36, -2.13);
  add(new THREE.BoxGeometry(1.5, 0.12, 0.1), dark, 0, 0.36, 2.15);
  add(new THREE.BoxGeometry(1.62, 0.07, 0.06), brake, 0, 0.74, -2.17).name = 'brake_light';
  for (const side of [-1, 1]) {
    add(new THREE.BoxGeometry(0.42, 0.07, 0.08), head, side * 0.64, 0.58, 2.11);
    add(new THREE.BoxGeometry(0.05, 0.16, 0.24), dark, side * 0.62, 1.02, -1.98);
    add(new THREE.BoxGeometry(0.22, 0.13, 0.12), paint, side * 0.95, 0.98, 0.55);
    add(new THREE.CylinderGeometry(0.055, 0.055, 0.12, 14).rotateX(Math.PI / 2), metal, side * 0.5, 0.33, -2.2);
  }
  add(new THREE.BoxGeometry(1.66, 0.04, 0.3), paint, 0, 1.11, -2.0);

  const tire = new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.25, 32).rotateZ(Math.PI / 2);
  const rim = new THREE.CylinderGeometry(0.235, 0.235, 0.256, 24).rotateZ(Math.PI / 2);
  const spoke = new THREE.BoxGeometry(0.27, 0.42, 0.05);
  WHEELS.forEach((name, i) => {
    const w = new THREE.Group();
    w.name = name;
    // 차 앞이 +Z 일 때 왼쪽은 +X
    w.position.set(i % 2 === 0 ? 0.82 : -0.82, WHEEL_RADIUS, i < 2 ? axle : -axle);
    w.add(new THREE.Mesh(tire, dark), new THREE.Mesh(rim, glass));
    for (let k = 0; k < 3; k++) {
      const m = new THREE.Mesh(spoke, metal);
      m.rotation.x = (k * Math.PI) / 3;
      w.add(m);
    }
    car.add(w);
  });
  return car;
}
