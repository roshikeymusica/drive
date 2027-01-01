import type { Tuning } from '../config/tuning';
import { DEG, approach, clamp, damp, lerp } from '../core/math';

/**
 * 아케이드식 자동차 물리. 화면과 무관한 순수 계산이라 자동 테스트가 가능하다.
 *
 * 방향 약속: 위가 +Y, heading 0 이면 차 앞이 +Z. heading 과 steer 는 왼쪽이 +.
 *
 * 핵심은 "미끄럼 각도"(차 앞 방향과 실제로 움직이는 방향의 차이) 하나다.
 *  - 평소: 움직이는 방향이 차 앞을 빠르게 따라간다 → 미끄러지지 않음
 *  - 드리프트: 핸들을 꺾은 만큼이 곧 미끄럼 각도의 목표가 된다 → 쉽게 유지되고,
 *    핸들을 놓으면 저절로 펴지고, 반대로 꺾으면 반대쪽 드리프트로 넘어간다
 */
export interface CarInput {
  throttle: number; // 0..1
  brake: number; // 0..1, 멈춘 뒤에는 후진
  steer: number; // -1(오른쪽)..1(왼쪽)
  handbrake: boolean;
}

export interface CarState {
  x: number;
  z: number;
  vx: number;
  vz: number;
  heading: number;
  yawRate: number;
  /** 부드럽게 처리된 핸들 -1..1 */
  steer: number;
  drifting: boolean;
  driftTime: number;
  /** 드리프트가 섞인 정도 0..1. 접지가 서서히 돌아오게 한다. */
  driftAmount: number;
  /** 미끄럼 각도(라디안). 차 앞이 진행 방향보다 왼쪽이면 + */
  slip: number;
  /** 앞으로 가는 속도. 후진이면 음수 */
  forwardSpeed: number;
  /** 차체 기울기 연출용 가속도 */
  accelForward: number;
  accelLeft: number;
  /** 바퀴가 굴러간 각도 */
  wheelSpin: number;
}

const WHEELBASE = 2.6;
export const WHEEL_RADIUS = 0.34;

export function createCar(x = 0, z = 0, heading = 0): CarState {
  return {
    x, z, heading,
    vx: 0, vz: 0, yawRate: 0, steer: 0,
    drifting: false, driftTime: 0, driftAmount: 0, slip: 0,
    forwardSpeed: 0, accelForward: 0, accelLeft: 0, wheelSpin: 0,
  };
}

export function stepCar(c: CarState, input: CarInput, t: Tuning, dt: number): void {
  const oldVx = c.vx;
  const oldVz = c.vz;
  let fx = Math.sin(c.heading);
  let fz = Math.cos(c.heading);
  let forward = c.vx * fx + c.vz * fz;
  let speed = Math.hypot(c.vx, c.vz);
  const speed01 = clamp(speed / t.topSpeed, 0, 1);

  // 1) 핸들: 키보드는 0 아니면 1이라 서서히 꺾이게 한다
  const returning = Math.abs(input.steer) < Math.abs(c.steer) || input.steer * c.steer < 0;
  const steerRate = returning ? t.steerOut : t.steerIn * (1 - t.steerHighSpeedSlow * speed01);
  c.steer = approach(c.steer, clamp(input.steer, -1, 1), steerRate * dt);

  // 2) 드리프트 시작과 끝
  const wantsDrift = input.handbrake && forward > t.driftMinSpeed && Math.abs(c.steer) > 0.15;
  if (!c.drifting && wantsDrift) {
    c.drifting = true;
    c.driftTime = 0;
  } else if (c.drifting) {
    c.driftTime += dt;
    // 핸들이 원하는 각도까지 작아야 끝낸다. 반대쪽으로 넘어가며 0도를 스치는 순간은 제외
    const exit = t.driftExitAngle * DEG;
    const wanted = Math.abs(c.steer) * t.driftAngle * DEG;
    const straight = Math.abs(c.slip) < exit && wanted < exit && !input.handbrake && c.driftTime > 0.35;
    if (straight || forward < t.driftMinSpeed * 0.6) c.drifting = false;
  }
  c.driftAmount = c.drifting
    ? approach(c.driftAmount, 1, 8 * dt)
    : approach(c.driftAmount, 0, t.driftRecover * dt);
  const drift = c.driftAmount;

  // 3) 가속과 감속. 드리프트 중에는 엔진 힘이 진행 방향으로도 걸려 속도가 덜 죽는다
  let ax = 0;
  let az = 0;
  const pushForward = (a: number) => {
    const k = speed > 1 ? drift * 0.8 : 0;
    ax += a * lerp(fx, c.vx / (speed || 1), k);
    az += a * lerp(fz, c.vz / (speed || 1), k);
  };
  let drag = 0;
  if (input.throttle > 0) {
    if (forward < -0.5) drag += t.brakePower * input.throttle;
    else pushForward(t.enginePower * input.throttle * (1 - (speed / t.topSpeed) ** 1.6));
  }
  if (input.brake > 0) {
    if (forward > 0.5) drag += t.brakePower * input.brake;
    else if (input.throttle === 0) pushForward(-t.enginePower * 0.6 * input.brake * (1 - speed / t.reverseSpeed));
  }
  if (input.throttle === 0) drag += t.coastDrag * (0.25 + 0.75 * speed01) * (input.brake > 0 ? 0 : 1);
  if (input.handbrake) drag += t.handbrakeDrag;
  drag += t.driftDrag * drift * Math.abs(Math.sin(c.slip));

  c.vx += ax * dt;
  c.vz += az * dt;
  speed = Math.hypot(c.vx, c.vz);
  const kept = speed > 1e-6 ? Math.max(0, speed - drag * dt) / speed : 0;
  c.vx *= kept;
  c.vz *= kept;
  speed *= kept;

  // 4) 움직이는 방향을 차 앞쪽으로 돌린다 (빠르기는 그대로라 코너에서 속도를 잃지 않는다)
  forward = c.vx * fx + c.vz * fz;
  const sign = forward >= 0 ? 1 : -1;
  const left = c.vx * fz - c.vz * fx;
  const slip = speed > 0.05 ? Math.atan2(-left * sign, Math.abs(forward)) : 0;
  const safeSpeed = Math.max(speed, 3);
  const maxSlip = t.driftAngle * DEG;
  const gripLimit = (t.corneringGrip * 1.6) / safeSpeed + 0.5;
  const gripTurn = clamp(slip * t.gripAlign, -gripLimit, gripLimit);
  const driftTurn = clamp(
    ((Math.sin(slip) / Math.sin(maxSlip)) * t.driftTurn) / safeSpeed,
    -t.maxYawRate, t.maxYawRate,
  );
  const pathTurn = lerp(gripTurn, driftTurn, drift);
  const a = clamp(pathTurn * dt, -Math.abs(slip), Math.abs(slip)); // 지나쳐서 떨리지 않게
  const sin = Math.sin(a);
  const cos = Math.cos(a);
  [c.vx, c.vz] = [c.vx * cos + c.vz * sin, c.vz * cos - c.vx * sin];

  // 5) 차체 회전
  const bicycle = (Math.abs(forward) / WHEELBASE) * Math.tan(t.steerLowAngle * DEG);
  const gripYaw = c.steer * sign * Math.min(bicycle, t.corneringGrip / safeSpeed, t.maxYawRate);
  const powered = input.handbrake ? 1 : lerp(t.driftCoastAngle, 1, input.throttle);
  const targetSlip = c.steer * maxSlip * powered;
  const driftYaw = clamp(pathTurn + (targetSlip - slip) * t.driftSpring, -t.maxYawRate * 2, t.maxYawRate * 2);
  const response = lerp(t.yawResponse, Math.max(t.yawResponse, t.driftSpring * 4), drift);
  c.yawRate += (lerp(gripYaw, driftYaw, drift) - c.yawRate) * damp(response, dt);
  c.heading += c.yawRate * dt;

  c.x += c.vx * dt;
  c.z += c.vz * dt;

  // 6) 다른 곳에서 쓰는 값 정리
  fx = Math.sin(c.heading);
  fz = Math.cos(c.heading);
  c.forwardSpeed = c.vx * fx + c.vz * fz;
  const leftSpeed = c.vx * fz - c.vz * fx;
  c.slip = speed > 0.5 ? Math.atan2(-leftSpeed * sign, Math.abs(c.forwardSpeed)) : 0;
  const dvx = (c.vx - oldVx) / dt;
  const dvz = (c.vz - oldVz) / dt;
  c.accelForward = dvx * fx + dvz * fz;
  c.accelLeft = dvx * fz - dvz * fx;
  c.wheelSpin += (c.forwardSpeed / WHEEL_RADIUS) * dt;
}

/** 직전 상태와 현재 상태 사이를 이어 그려서 어떤 주사율에서도 매끄럽게 보이게 한다. */
export function interpolateCar(out: CarState, a: CarState, b: CarState, k: number): void {
  Object.assign(out, b);
  for (const key of ['x', 'z', 'vx', 'vz', 'heading', 'steer', 'slip', 'driftAmount', 'wheelSpin', 'accelForward', 'accelLeft'] as const) {
    out[key] = lerp(a[key], b[key], k);
  }
}
