import * as THREE from 'three';
import type { Tuning } from '../config/tuning';
import { DEG, clamp, damp, lerp } from '../core/math';
import type { CarState } from './physics';

const Y = new THREE.Vector3(0, 1, 0);

/** 차 상태를 눈에 보이는 기울기와 바퀴 각도로 바꾼다. 내 차와 상대 차가 같이 쓴다 */
export class CarMotion {
  /** 땅 기울기와 차 방향 */
  readonly turn = new THREE.Quaternion();
  roll = 0;
  pitch = 0;
  /** 앞바퀴가 꺾인 각도 */
  front = 0;
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly normal = new THREE.Vector3();
  private readonly yaw = new THREE.Quaternion();

  update(c: CarState, t: Tuning, dt: number): void {
    // 땅 기울기에 맞춰 눕힌 다음 차 방향으로 돌린다
    if (c.grounded) this.normal.set(-c.gradX, 1, -c.gradZ).normalize();
    this.up.lerp(this.normal, damp(c.grounded ? 16 : 1, dt)).normalize();
    this.turn.setFromUnitVectors(Y, this.up).multiply(this.yaw.setFromAxisAngle(Y, c.heading));
    const k = damp(7, dt);
    this.roll += (clamp(c.accelLeft / 30, -1, 1) * t.bodyRoll - this.roll) * k;
    this.pitch += (clamp(-c.accelForward / 30, -1, 1) * t.bodyPitch - this.pitch) * k;
    // 드리프트 중에는 앞바퀴가 실제 진행 방향을 향한다(카운터 스티어)
    const normal = c.steer * lerp(30, 10, clamp(c.forwardSpeed / 50, 0, 1)) * DEG;
    const counter = clamp(-c.slip + c.steer * 8 * DEG, -40 * DEG, 40 * DEG);
    this.front = lerp(normal, counter, c.driftAmount);
  }
}
