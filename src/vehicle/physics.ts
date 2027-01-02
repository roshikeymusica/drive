import type { Tuning } from '../config/tuning';
import { RACE } from '../config/race';
import { DEG, approach, clamp, damp, lerp, wrapAngle } from '../core/math';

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
  /** 부스트 키. 레이스에서만 쓴다 */
  boost?: boolean;
}

export interface RailHit {
  nx: number;
  nz: number;
  depth: number;
  /** 밖으로 나가는 중이 아니어도 늘 밀어낸다 (다른 차에 밀려 들어간 경우) */
  solid?: boolean;
}

/** 차가 딛는 땅. 좌표는 원점을 빼지 않은 게임 좌표 */
export interface Ground {
  /** y 를 주면 그 높이에서 딛는 층을 고른다(다리 위와 아래, 터널 안과 산 위). 없으면 길 */
  height(x: number, z: number, y?: number): number;
  paved(x: number, z: number, y?: number): boolean;
  /** 가드레일, 난간, 터널 벽에 파고들었으면 밀어낼 방향(단위 벡터)과 깊이 */
  rail(x: number, z: number, y?: number): RailHit | null;
  /** 차가 뜨는 언덕에서 땅이 아래로 굽은 정도(1/m). 다른 곳은 0 */
  crest?(z: number): number;
  /** 접지 배율. 비가 오면 1 보다 작다 */
  readonly grip?: number;
}
const FLAT: Ground = { height: () => 0, paved: () => true, rail: () => null };

export interface CarState {
  x: number;
  y: number;
  vy: number;
  grounded: boolean;
  paved: boolean;
  /** 땅 기울기: x, z 로 1m 갈 때 높이 변화 */
  gradX: number;
  gradZ: number;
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
  /** 가드레일을 긁는 세기 0..1 (소리와 불꽃용) */
  scrape: number;
  /** 부스트가 남은 시간(초). 0 이면 꺼져 있다 */
  boost: number;
  /** 바퀴가 굴러간 각도 */
  wheelSpin: number;
}

const WHEELBASE = 2.6;
export const WHEEL_RADIUS = 0.34;

export function createCar(x = 0, z = 0, heading = 0): CarState {
  return {
    x, z, heading,
    y: 0, vy: 0, grounded: true, paved: true, gradX: 0, gradZ: 0,
    vx: 0, vz: 0, yawRate: 0, steer: 0,
    drifting: false, driftTime: 0, driftAmount: 0, slip: 0,
    forwardSpeed: 0, accelForward: 0, accelLeft: 0, scrape: 0, boost: 0, wheelSpin: 0,
  };
}

export function stepCar(c: CarState, input: CarInput, t: Tuning, dt: number, ground: Ground = FLAT): void {
  const grip = !c.grounded ? 0 : c.paved ? 1 : t.offroadGrip;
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
    if (!c.grounded) return;
    ax += a * lerp(fx, c.vx / (speed || 1), k);
    az += a * lerp(fz, c.vz / (speed || 1), k);
  };
  let drag = 0;
  if (input.throttle > 0) {
    if (forward < -0.5) drag += t.brakePower * input.throttle;
    else {
      // 부스트는 엔진에만 건다. t.topSpeed 를 바꾸면 핸들 감각과 카메라까지 달라진다
      const { power, topSpeed } = c.boost > 0 ? RACE.boost : { power: 1, topSpeed: 1 };
      pushForward(t.enginePower * power * input.throttle * (1 - (speed / (t.topSpeed * topSpeed)) ** 1.6));
    }
  }
  if (input.brake > 0) {
    if (forward > 0.5) drag += t.brakePower * input.brake;
    else if (input.throttle === 0) pushForward(-t.enginePower * 0.6 * input.brake * (1 - speed / t.reverseSpeed));
  }
  if (input.throttle === 0) drag += t.coastDrag * (0.25 + 0.75 * speed01) * (input.brake > 0 ? 0 : 1);
  if (input.handbrake) drag += t.handbrakeDrag;
  drag += t.driftDrag * drift * Math.abs(Math.sin(c.slip));

  if (!c.paved) drag += t.offroadDrag * clamp(speed / 20, 0, 1);
  if (!c.grounded) drag = 0;
  else {
    // 비탈에서 미끄러지는 힘. 포장도로에서는 반만 걸어 세워 둔 차가 흐르지 않게 한다
    const pull = (t.gravity * (c.paved ? 0.5 : 1)) / (1 + c.gradX ** 2 + c.gradZ ** 2);
    ax -= c.gradX * pull;
    az -= c.gradZ * pull;
  }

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
  const wet = ground.grip ?? 1;
  const gripLimit = (t.corneringGrip * wet * 1.6) / safeSpeed + 0.5;
  const gripTurn = clamp(slip * t.gripAlign, -gripLimit, gripLimit);
  const driftTurn = clamp(
    ((Math.sin(slip) / Math.sin(maxSlip)) * t.driftTurn * wet) / safeSpeed,
    -t.maxYawRate, t.maxYawRate,
  );
  const pathTurn = lerp(gripTurn, driftTurn, drift) * grip;
  const a = clamp(pathTurn * dt, -Math.abs(slip), Math.abs(slip)); // 지나쳐서 떨리지 않게
  const sin = Math.sin(a);
  const cos = Math.cos(a);
  [c.vx, c.vz] = [c.vx * cos + c.vz * sin, c.vz * cos - c.vx * sin];

  // 5) 차체 회전
  const bicycle = (Math.abs(forward) / WHEELBASE) * Math.tan(t.steerLowAngle * DEG);
  const gripYaw = c.steer * sign * Math.min(bicycle, (t.corneringGrip * wet * grip) / safeSpeed, t.maxYawRate);
  const powered = input.handbrake ? 1 : lerp(t.driftCoastAngle, 1, input.throttle);
  const targetSlip = c.steer * maxSlip * powered;
  const driftYaw = clamp(pathTurn + (targetSlip - slip) * t.driftSpring, -t.maxYawRate * 2, t.maxYawRate * 2);
  const response = lerp(t.yawResponse, Math.max(t.yawResponse, t.driftSpring * 4), drift);
  if (c.grounded) c.yawRate += (lerp(gripYaw, driftYaw, drift) - c.yawRate) * damp(response, dt);
  c.heading += c.yawRate * dt;

  c.x += c.vx * dt;
  c.z += c.vz * dt;
  touchGround(c, t, dt, ground);

  // 6) 다른 곳에서 쓰는 값 정리
  fx = Math.sin(c.heading);
  fz = Math.cos(c.heading);
  c.forwardSpeed = c.vx * fx + c.vz * fz;
  const leftSpeed = c.vx * fz - c.vz * fx;
  speed = Math.hypot(c.vx, c.vz);
  c.slip = speed > 0.5 ? Math.atan2(-leftSpeed * sign, Math.abs(c.forwardSpeed)) : 0;
  const dvx = (c.vx - oldVx) / dt;
  const dvz = (c.vz - oldVz) / dt;
  c.accelForward = dvx * fx + dvz * fz;
  c.accelLeft = dvx * fz - dvz * fx;
  c.boost = c.boost > dt ? c.boost - dt : 0;
  c.wheelSpin += (c.forwardSpeed / WHEEL_RADIUS) * dt;
}

/** 가드레일, 높낮이, 절벽 처리 */
function touchGround(c: CarState, t: Tuning, dt: number, ground: Ground): void {
  const rail = ground.rail(c.x, c.z, c.y);
  c.scrape = Math.max(0, c.scrape - dt * 6);
  if (rail) {
    const into = -(c.vx * rail.nx + c.vz * rail.nz);
    if (into > 0 || rail.solid) {
      c.x += rail.nx * rail.depth;
      c.z += rail.nz * rail.depth;
    }
    if (into > 0) {
      c.scrape = Math.min(1, Math.max(c.scrape, 0.35 + into / 8) * clamp(Math.hypot(c.vx, c.vz) / 15, 0, 1));
      // 박히지 않고 레일을 따라 미끄러진다
      c.vx += rail.nx * into * 1.15;
      c.vz += rail.nz * into * 1.15;
      const speed = Math.hypot(c.vx, c.vz);
      const keep = speed > 0 ? Math.max(0, speed - into * t.railScrub - 6 * dt) / speed : 0;
      c.vx *= keep;
      c.vz *= keep;
      // 차 머리도 레일 방향으로 슬쩍 돌려준다
      const along = Math.atan2(c.vx, c.vz);
      if (c.forwardSpeed > 3) c.heading += wrapAngle(along - c.heading) * damp(5, dt);
    }
  }

  const before = c.y;
  const rising = Math.max(c.vy, 0);
  const h = ground.height(c.x, c.z, c.y);
  c.vy -= t.gravity * dt;
  c.y += c.vy * dt;
  // 땅에 닿았거나, 달리던 중 살짝 뜬 정도면 땅에 붙인다. 뜨는 언덕을 중력이 못 붙잡을 만큼 빠르게 넘을 때는 그대로 뜬다
  const thrown = (ground.crest?.(c.z) ?? 0) * (c.vx * c.vx + c.vz * c.vz) > t.gravity;
  if (c.y <= h || (c.grounded && !thrown && c.y - h < 0.06)) {
    c.y = h;
    c.vy = clamp((h - before) / dt, -40, 12);
    // 레일에 밀려 옆으로 옮겨진 만큼의 높이 차이로 튀어 오르지 않게 한다
    if (rail) c.vy = Math.min(c.vy, rising);
    c.grounded = true;
  } else {
    c.grounded = false;
  }
  const e = 1.1;
  c.gradX = (ground.height(c.x + e, c.z, c.y) - ground.height(c.x - e, c.z, c.y)) / (2 * e);
  c.gradZ = (ground.height(c.x, c.z + e, c.y) - ground.height(c.x, c.z - e, c.y)) / (2 * e);
  c.paved = ground.paved(c.x, c.z, c.y);

  // 너무 가파른 곳은 벽처럼 막는다
  const grade = Math.hypot(c.gradX, c.gradZ);
  if (c.grounded && grade > 0.85) {
    const ux = c.gradX / grade;
    const uz = c.gradZ / grade;
    const climb = c.vx * ux + c.vz * uz;
    if (climb > 0) {
      const cut = climb * damp(14 * (grade - 0.7), dt);
      c.vx -= ux * cut;
      c.vz -= uz * cut;
    }
  }
}

/** 물에 빠진 차: 물의 저항으로 느려지면서 가라앉는다 */
export function sinkCar(c: CarState, dt: number, floor: number): void {
  const keep = Math.exp(-2.6 * dt);
  c.vx *= keep;
  c.vz *= keep;
  c.vy += (-1.5 - c.vy) * damp(5, dt);
  c.yawRate *= keep;
  c.heading += c.yawRate * dt;
  c.x += c.vx * dt;
  c.z += c.vz * dt;
  c.y = Math.max(c.y + c.vy * dt, floor);
  c.forwardSpeed = c.vx * Math.sin(c.heading) + c.vz * Math.cos(c.heading);
  c.grounded = false;
  c.drifting = false;
  c.scrape = c.accelForward = c.accelLeft = 0;
}

/** 직전 상태와 현재 상태 사이를 이어 그려서 어떤 주사율에서도 매끄럽게 보이게 한다. */
export function interpolateCar(out: CarState, a: CarState, b: CarState, k: number): void {
  Object.assign(out, b);
  for (const key of ['x', 'y', 'z', 'gradX', 'gradZ', 'vx', 'vz', 'heading', 'steer', 'slip', 'driftAmount', 'wheelSpin', 'accelForward', 'accelLeft'] as const) {
    out[key] = lerp(a[key], b[key], k);
  }
}
