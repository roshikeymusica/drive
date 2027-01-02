import { AI } from '../config/ai';
import type { Tuning } from '../config/tuning';
import { clamp, wrapAngle } from '../core/math';
import { Driver, type Seen } from '../modes/driver';
import type { Rival } from '../modes/field';
import type { Race } from '../modes/race';
import { trackOf } from '../modes/track';
import { crash, keepInside } from '../vehicle/crash';
import { createCar, stepCar, type CarInput, type CarState, type Ground } from '../vehicle/physics';
import type { Pose } from '../world/gen/course';
import type { Hit, Moment } from './wire';

const DT = 1 / 120;
const STALE = 250; // 이만큼 소식이 없으면 그 자리에 세우고 충돌을 끈다 (ms)
const MATCH = 250; // 이 안에 서로 알린 충돌은 같은 충돌로 친다 (ms)
const MERGE = 150; // 이 안에 다시 닿으면 앞의 충돌에 이어진 것이다 (ms)
const HARD = 0.5; // 이보다 살살 닿은 것은 알리지 않는다 (m/s)
/** 복귀하고 나서 충돌이 꺼져 있는 시간 (초) */
export const GHOST = 1.5;
/** 이만큼 떨어져야 꺼졌던 충돌을 다시 켠다 (m) */
export const APART = 5.2;
const JUMP = 6; // 예측과 이보다 다르면 나눠 맞추지 않고 바로 옮긴다 (m)
const SETTLE = 9; // 예측이 틀린 만큼을 맞추는 빠르기 (1/초)
const HANDBRAKE: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: true };

/** 내 쪽 차가 상대 차에 준 충격. 상대가 알아채고 보낸 상태가 올 때까지 예측에 넣어 둔다 */
interface Push { n: number; at: number; dx: number; dz: number; yaw: number }
export type Bump = Omit<Hit, 't'>;

/** 다른 컴퓨터가 계산하는 차 한 대. 마지막으로 받은 상태에서 지금 시각까지 같은 물리로 앞으로 계산해 그린다 */
export class Remote {
  readonly rival: Rival;
  last: Moment | null = null;
  /** 어긋남을 섞지 않은 예측 */
  private base: CarState;
  /** 화면의 차와 예측의 차이. 조금씩 0 이 된다 */
  private readonly off = { x: 0, y: 0, z: 0, heading: 0 };
  private keys = HANDBRAKE;
  private time = 0;
  private next: Moment | null = null;
  private pushes: Push[] = [];
  private driver: Driver | null = null;
  private tick = 0;

  constructor(private readonly race: Race, private readonly ground: Ground, private readonly t: Tuning, who: Pick<Rival, 'name' | 'color'>, p: Pose) {
    this.base = { ...createCar(p.x, p.z, p.heading), y: ground.height(p.x, p.z) };
    const racer = race.join();
    racer.place(this.base);
    this.rival = { name: who.name, color: who.color, racer, car: { ...this.base }, before: { ...this.base }, braking: true };
  }

  receive(s: Moment): void {
    if (s.time <= (this.next ?? this.last)?.time! || s.time > this.time + 1000 || s.time < this.time - 3000) return;
    // 길에서 멀리 떨어진 자리는 있을 수 없다
    if (!this.race.course.road.nearest(s.car.x, s.car.z, 30)) return;
    this.next = s;
  }

  get stale(): boolean {
    return !this.last || this.time - this.last.time > STALE;
  }

  /** 지금 물리 상태의 시각(ms)에 맞춘다. 새로 온 상태가 있으면 거기서부터 다시 계산한다 */
  sync(time: number): void {
    this.time = time;
    const s = this.next;
    if (!s) return;
    this.next = null;
    const { car } = this.rival;
    const jumped = !this.last || this.last.jump !== s.jump;
    this.last = s;
    this.keys = s.keys;
    const spin = this.base.wheelSpin;
    const b = this.base = { ...s.car, wheelSpin: spin };
    // 상대가 이미 겪은 충돌은 받은 상태에 들어 있다
    this.pushes = this.pushes.filter((p) => time - p.at < 1500 && s.seen < p.n && !(s.hitAt >= 0 && Math.abs(s.hitAt - p.at) < MATCH));
    const left = [...this.pushes];
    const push = (until: number) => {
      while (left.length && left[0]!.at <= until) {
        const p = left.shift()!;
        b.vx += p.dx;
        b.vz += p.dz;
        b.yawRate += p.yaw;
      }
    };
    let at = s.time;
    const end = Math.min(time, at + STALE);
    for (; at + DT * 1000 <= end; at += DT * 1000) {
      push(at);
      stepCar(b, this.keys, this.t, DT, this.ground);
    }
    push(Infinity);
    const rest = clamp((end - at) / 1000, -0.05, DT);
    b.x += b.vx * rest;
    b.z += b.vz * rest;
    b.heading += b.yawRate * rest;
    b.wheelSpin = spin;
    const { off } = this;
    Object.assign(off, { x: car.x - b.x, y: car.y - b.y, z: car.z - b.z, heading: wrapAngle(car.heading - b.heading) });
    if (jumped || Math.hypot(off.x, off.z) > JUMP) {
      Object.assign(off, { x: 0, y: 0, z: 0, heading: 0 });
      this.show();
      Object.assign(this.rival.before, car);
    } else this.show();
  }

  private show(): void {
    const { base: b, off } = this;
    Object.assign(this.rival.car, b, { x: b.x + off.x, y: b.y + off.y, z: b.z + off.z, heading: b.heading + off.heading });
  }

  step(dt: number): void {
    const { rival } = this;
    const { car } = rival;
    Object.assign(rival.before, car);
    this.time += dt * 1000;
    if (!this.stale) stepCar(this.base, this.keys, this.t, dt, this.ground);
    const k = Math.exp(-SETTLE * dt);
    for (const key of ['x', 'y', 'z', 'heading'] as const) this.off[key] *= k;
    this.show();
    rival.braking = this.keys.brake > 0 || this.keys.handbrake;
    rival.racer.dist = this.race.course.at(car.x, car.z);
  }

  /** 승부가 난 뒤에는 상대의 상태를 기다리지 않고 AI 가 이어서 몬다 */
  drive(dt: number, me: CarState): void {
    const { rival, race } = this;
    const { car, racer } = rival;
    const track = trackOf(race.course);
    Object.assign(rival.before, car);
    this.driver ??= new Driver(1, 0, 'normal', track, this.t, track.aside(racer.dist, car.x, car.z));
    if (this.tick++ % AI.think === 0) {
      this.keys = this.driver.think(dt * AI.think, car, track.see(racer.dist, car), [track.see(race.me.dist, me)], racer);
      this.keys.boost = false;
    }
    stepCar(car, this.keys, this.t, dt, this.ground);
    rival.braking = this.keys.brake > 0 || this.keys.handbrake;
    racer.dist = race.course.at(car.x, car.z);
  }

  /** 충돌로 화면의 차가 was 에서 지금으로 바뀌었다. 예측도 똑같이 옮긴다 */
  shove(was: CarState): void {
    for (const key of ['x', 'z', 'vx', 'vz', 'yawRate'] as const) this.base[key] += this.rival.car[key] - was[key];
  }
  push(p: Push): void {
    this.pushes.push(p);
  }

  see(): Seen {
    return trackOf(this.race.course).see(this.rival.racer.dist, this.rival.car);
  }
}

/** 한 컴퓨터와 주고받는 충돌 알림 */
export class Wire {
  /** 상대가 알린 충돌 가운데 마지막으로 처리한 번호 */
  seen = 0;
  /** 내가 알린 충돌의 수 */
  count = 0;
}

/** 내 쪽에서 계산하는 차. hitAt 은 마지막으로 부딪힌 시각이고 없으면 -1 */
export interface Own { car: CarState; hitAt: number }

/** 시각이 가까운 것을 찾아 지운다. 오래된 것도 같이 지운다 */
function pair(list: number[], at: number): boolean {
  while (list.length && at - list[0]! > 2000) list.shift();
  const i = list.findIndex((t) => Math.abs(t - at) < MATCH);
  if (i >= 0) list.splice(i, 1);
  return i >= 0;
}

/**
 * 내 쪽 차 하나와 다른 컴퓨터의 차 하나 사이의 충돌.
 * 부딪히면 각자 자기 차만 진짜로 밀고, 상대가 밀리는 것은 예측만 해 둔다.
 */
export class Contact {
  /** 지금 부딪힐 수 있는지 */
  solid = false;
  /** 아직 짝을 찾지 못한 충돌의 시각: 내가 먼저 계산한 것과 상대가 먼저 알린 것 */
  private felt: number[] = [];
  private heard: number[] = [];
  private touched = -Infinity;
  private apart = true;
  /** 내가 마지막으로 알린 충격. 이어서 비비면 여기에 더한다 */
  private last: Push | null = null;

  constructor(private readonly own: Own, private readonly other: Remote, private readonly wire: Wire, private readonly ground: Ground, private readonly tell: (b: Bump) => void) {}

  /** closed 면 잠깐 꺼 두고, 풀린 뒤에도 겹쳐 있으면 떨어질 때까지 기다린다 */
  check(closed: boolean): void {
    const { car } = this.other.rival;
    if (closed) this.apart = false;
    else if (Math.hypot(this.own.car.x - car.x, this.own.car.z - car.z) > APART) this.apart = true;
    this.solid = this.other.last !== null && this.apart && !closed;
  }

  /** 상대가 알린 충돌을 내 차에 한 번만 적용한다. 부딪힌 빠르기를 돌려준다 */
  feel(h: Bump, time: number): number {
    const { car } = this.own;
    // 내 쪽에서도 이미 계산한 충돌이면 넘어간다
    if (pair(this.felt, h.at) || !this.solid || Math.abs(time - h.at) > 1000) return 0;
    this.heard.push(h.at);
    car.vx += h.dx;
    car.vz += h.dz;
    car.yawRate += h.yaw;
    this.own.hitAt = time;
    keepInside(car, this.ground);
    return Math.hypot(h.dx, h.dz) * 1.7;
  }

  touch(time: number): number {
    const { own, other } = this;
    const { car } = other.rival;
    const me = own.car;
    if (!this.solid || Math.abs(me.x - car.x) > APART || Math.abs(me.z - car.z) > APART) return 0;
    const was = { ...car };
    const mine = { ...me };
    const hit = crash(me, car);
    if (hit === null) return 0;
    const fresh = time - this.touched > MERGE;
    // 상대가 먼저 알려 줘서 이미 밀린 충돌이다. 겹친 것만 떼고 속도는 그대로 둔다
    const again = fresh && hit > 0 && pair(this.heard, time);
    if (again) Object.assign(me, { vx: mine.vx, vz: mine.vz, yawRate: mine.yawRate });
    keepInside(me, this.ground);
    keepInside(car, this.ground);
    other.shove(was);
    this.touched = time;
    const change = { dx: car.vx - was.vx, dz: car.vz - was.vz, yaw: car.yawRate - was.yawRate };
    const { last } = this;
    if (!fresh && last) {
      last.dx += change.dx;
      last.dz += change.dz;
      last.yaw = clamp(last.yaw + change.yaw, -0.7, 0.7);
    } else if (hit > HARD) {
      const n = again ? Infinity : ++this.wire.count;
      other.push(this.last = { n, at: time, ...change });
      own.hitAt = time;
      if (again) return hit;
      this.felt.push(time);
      this.tell({ n, at: time, ...change });
    }
    return hit;
  }
}
