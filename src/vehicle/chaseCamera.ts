import * as THREE from 'three';
import { RACE } from '../config/race';
import type { Tuning } from '../config/tuning';
import { clamp, damp, lerp, wrapAngle } from '../core/math';
import type { CarState } from './physics';

/** 차 뒤를 따라가는 카메라. 속도가 오르면 시야각이 넓어지고 낮은 떨림이 생긴다. */
export class ChaseCamera {
  readonly camera = new THREE.PerspectiveCamera(60, 1, 0.3, 6000);
  private yaw = 0;
  private speed01 = 0;
  private pull = 0;
  private bank = 0;
  private time = 0;
  private grade = 0;
  private y = 0;
  private jolt = 0;
  private boost = 0;
  private readonly look = new THREE.Vector3();

  snap(c: CarState): void {
    this.yaw = c.heading;
    this.speed01 = this.pull = this.bank = this.grade = this.boost = 0;
    this.y = c.y;
  }

  /** 부딪혔을 때 한 번 크게 흔든다 */
  kick(strength: number): void {
    this.jolt = Math.min(1, Math.max(this.jolt, strength));
  }

  /** px, pz 는 원점을 뺀 화면용 좌표. floor 는 그 좌표의 땅 높이 */
  update(c: CarState, px: number, pz: number, t: Tuning, dt: number, floor: (x: number, z: number) => number, shake = 1, confine: (x: number, z: number) => { x: number; z: number } = (x, z) => ({ x, z })): void {
    this.time += dt;
    const speed = Math.hypot(c.vx, c.vz);
    this.speed01 += (clamp(speed / t.topSpeed, 0, 1) - this.speed01) * damp(4, dt);
    const s = this.speed01;
    this.boost += ((c.boost > 0 ? 1 : 0) - this.boost) * damp(c.boost > 0 ? 5 : 2.5, dt);

    // slip 을 빼면 차 앞 방향에서 실제 진행 방향 쪽으로 시선이 옮겨진다
    const reversing = c.forwardSpeed < -1;
    const target = c.heading - (reversing ? 0 : c.slip * t.camDriftLook);
    this.yaw += wrapAngle(target - this.yaw) * damp(t.camFollow, dt);
    this.pull += (clamp(c.accelForward / 12, -1, 1) * 0.35 - this.pull) * damp(3, dt);
    this.bank += (clamp(c.accelLeft / 30, -1, 1) * 0.03 - this.bank) * damp(4, dt);

    const dist = t.camDistance + t.camSpeedPull * s + this.pull;
    const height = lerp(t.camHeight, t.camHeight * 0.85, s);
    const sx = Math.sin(this.yaw);
    const sz = Math.cos(this.yaw);
    const grade = clamp(c.gradX * sx + c.gradZ * sz, -0.5, 0.5);
    this.grade += (grade - this.grade) * damp(5, dt);
    this.y += (c.y - this.y) * damp(22, dt);

    // 주기가 서로 다른 사인을 섞은 떨림. 빠를수록 커진다
    this.jolt *= Math.exp(-6 * dt);
    const amp = t.shake * shake * (this.jolt * 0.16 + s ** 2.2 * 0.022 + c.driftAmount * 0.006 + this.boost * RACE.boost.shake + (c.paved ? 0 : Math.min(speed / 30, 1) * 0.035));
    const T = this.time;
    const shakeX = (Math.sin(T * 31) + Math.sin(T * 47.3 + 1)) * amp * 0.5;
    const shakeY = (Math.sin(T * 37.7 + 2) + Math.sin(T * 59.1)) * amp * 0.5;

    const { x: cx, z: cz } = confine(px - sx * dist + sz * shakeX, pz - sz * dist - sx * shakeX);
    const cy = Math.max(this.y + height - this.grade * dist * 0.85, floor(cx, cz) + 0.7);
    this.camera.position.set(cx, cy + shakeY, cz);
    this.look.set(px + sx * 6, this.y + 0.95 + this.grade * 6 + shakeY * 0.5, pz + sz * 6);
    this.camera.lookAt(this.look);
    this.camera.rotateZ(this.bank);
    this.camera.fov = t.fovBase + t.fovSpeedAdd * s ** 1.3 + this.boost * RACE.boost.fov * Math.min(shake, 1);
    this.camera.updateProjectionMatrix();
  }

  resize(w: number, h: number): void {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}
