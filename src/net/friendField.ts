import { AI } from '../config/ai';
import type { Tuning } from '../config/tuning';
import { clamp, wrapAngle } from '../core/math';
import { Driver, type Seen } from '../modes/driver';
import type { Rival, Rivals } from '../modes/field';
import type { Race } from '../modes/race';
import { Track } from '../modes/track';
import { crash, keepInside } from '../vehicle/crash';
import { createCar, stepCar, type CarInput, type CarState, type Ground } from '../vehicle/physics';
import type { Hit, Snapshot } from './wire';

const DT = 1 / 120;
const STALE = 250; // 이만큼 소식이 없으면 그 자리에 세우고 충돌을 끈다 (ms)
const MATCH = 250; // 이 안에 서로 알린 충돌은 같은 충돌로 친다 (ms)
const MERGE = 150; // 이 안에 다시 닿으면 앞의 충돌에 이어진 것이다 (ms)
const HARD = 0.5; // 이보다 살살 닿은 것은 알리지 않는다 (m/s)
const GHOST = 1.5; // 복귀하고 나서 충돌이 꺼져 있는 시간 (초)
const APART = 5.2; // 이만큼 떨어져야 꺼졌던 충돌을 다시 켠다 (m)
const JUMP = 6; // 예측과 이보다 다르면 나눠 맞추지 않고 바로 옮긴다 (m)
const SETTLE = 9; // 예측이 틀린 만큼을 맞추는 빠르기 (1/초)
const HANDBRAKE: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: true };
const COLOR = [0.05, 0.22, 0.6] as const;

/** 내가 상대 차에 준 충격. 상대가 알아채고 보낸 상태가 올 때까지 예측에 넣어 둔다 */
interface Push { n: number; at: number; dx: number; dz: number; yaw: number }

/** 시각이 가까운 것을 찾아 지운다. 오래된 것도 같이 지운다 */
function pair(list: number[], at: number): boolean {
  while (list.length && at - list[0]! > 2000) list.shift();
  const i = list.findIndex((t) => Math.abs(t - at) < MATCH);
  if (i >= 0) list.splice(i, 1);
  return i >= 0;
}

/**
 * 친구의 차. 마지막으로 받은 상태에서 지금 시각까지 같은 물리로 앞으로 계산해 그린다.
 * 부딪히면 각자 자기 차만 진짜로 밀고, 상대가 밀리는 것은 예측만 해 둔다.
 */
export class FriendField implements Rivals {
  readonly rivals: readonly Rival[];
  readonly track: Track;
  /** 복귀한 횟수 */
  jump = 0;
  /** 상대가 알린 충돌 가운데 마지막으로 처리한 번호 */
  seen = 0;
  /** 내 차가 마지막으로 부딪힌 시각 */
  hitAt = -1;
  /** 연결이 느려서 충돌을 끈 판인지 */
  slow = false;
  private readonly rival: Rival;
  /** 어긋남을 섞지 않은 예측 */
  private base: CarState;
  /** 화면의 차와 예측의 차이. 조금씩 0 이 된다 */
  private readonly off = { x: 0, y: 0, z: 0, heading: 0 };
  private keys = HANDBRAKE;
  private time = 0;
  private last: Snapshot | null = null;
  private next: Snapshot | null = null;
  private pushes: Push[] = [];
  /** 아직 짝을 찾지 못한 충돌의 시각: 내가 먼저 계산한 것과 상대가 먼저 알린 것 */
  private felt: number[] = [];
  private heard: number[] = [];
  private count = 0;
  private touched = -Infinity;
  private hits: Hit[] = [];
  private ghost = 0;
  private apart = true;
  private driver: Driver | null = null;
  private tick = 0;

  constructor(
    private readonly race: Race, private readonly ground: Ground, private readonly t: Tuning,
    name: string, private readonly tell: (h: Omit<Hit, 't'>) => void,
  ) {
    this.track = new Track(race.course);
    const p = race.course.grid(1 - race.slotIndex);
    this.base = { ...createCar(p.x, p.z, p.heading), y: ground.height(p.x, p.z) };
    const racer = race.join();
    racer.place(this.base);
    this.rival = { name, color: COLOR, racer, car: { ...this.base }, before: { ...this.base }, braking: true };
    this.rivals = [this.rival];
  }

  receive(s: Snapshot): void {
    if (s.time <= (this.next ?? this.last)?.time! || s.time > this.time + 1000 || s.time < this.time - 3000) return;
    // 길에서 멀리 떨어진 자리는 있을 수 없다
    if (!this.race.course.road.nearest(s.car.x, s.car.z, 30)) return;
    this.next = s;
  }
  hit(h: Hit): void {
    this.hits.push(h);
  }
  /** 내가 복귀했다 */
  jumped(): void {
    this.jump = (this.jump + 1) & 255;
    this.ghost = GHOST;
  }

  private get stale(): boolean {
    return !this.last || this.time - this.last.time > STALE;
  }
  /** 내 쪽 사정으로 충돌을 꺼 두었는지. 상대에게도 알린다 */
  get closed(): boolean {
    return this.ghost > 0 || (this.last !== null && this.stale);
  }

  /** 지금 물리 상태의 시각(ms)에 맞춘다. 새로 온 상태가 있으면 거기서부터 다시 계산한다 */
  sync(time: number): void {
    this.time = time;
    const s = this.next;
    if (!s || this.race.phase === 'done') return;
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

  step(dt: number, me: CarState): number {
    const { rival, race } = this;
    const { car, racer } = rival;
    Object.assign(rival.before, car);
    this.time += dt * 1000;
    if (race.phase === 'done') return this.drive(dt, me);
    this.ghost = Math.max(0, this.ghost - dt);
    if (!this.stale) stepCar(this.base, this.keys, this.t, dt, this.ground);
    const k = Math.exp(-SETTLE * dt);
    for (const key of ['x', 'y', 'z', 'heading'] as const) this.off[key] *= k;
    this.show();
    rival.braking = this.keys.brake > 0 || this.keys.handbrake;
    racer.dist = race.course.at(car.x, car.z);

    const closed = this.closed || !!this.last?.ghost;
    if (closed) this.apart = false;
    else if (Math.hypot(me.x - car.x, me.z - car.z) > APART) this.apart = true;
    const solid = this.last !== null && this.apart && !closed && !this.slow;
    const pushed = this.feel(me, solid);
    return Math.max(pushed, solid ? this.touch(me) : 0);
  }

  /** 상대가 알린 충돌을 내 차에 한 번만 적용한다 */
  private feel(me: CarState, solid: boolean): number {
    let most = 0;
    for (const h of this.hits.splice(0)) {
      if (h.n <= this.seen) continue;
      this.seen = h.n;
      // 내 쪽에서도 이미 계산한 충돌이면 넘어간다
      if (pair(this.felt, h.at) || !solid || Math.abs(this.time - h.at) > 1000) continue;
      this.heard.push(h.at);
      me.vx += h.dx;
      me.vz += h.dz;
      me.yawRate += h.yaw;
      this.hitAt = this.time;
      keepInside(me, this.ground);
      most = Math.max(most, Math.hypot(h.dx, h.dz) * 1.7);
    }
    return most;
  }

  private touch(me: CarState): number {
    const { car } = this.rival;
    const was = { ...car };
    const mine = { ...me };
    const hit = crash(me, car);
    if (hit === null) return 0;
    const fresh = this.time - this.touched > MERGE;
    // 상대가 먼저 알려 줘서 이미 밀린 충돌이다. 겹친 것만 떼고 속도는 그대로 둔다
    const again = fresh && hit > 0 && pair(this.heard, this.time);
    if (again) Object.assign(me, { vx: mine.vx, vz: mine.vz, yawRate: mine.yawRate });
    keepInside(me, this.ground);
    keepInside(car, this.ground);
    for (const key of ['x', 'z', 'vx', 'vz', 'yawRate'] as const) this.base[key] += car[key] - was[key];
    this.touched = this.time;
    const last = this.pushes.at(-1);
    const change = { dx: car.vx - was.vx, dz: car.vz - was.vz, yaw: car.yawRate - was.yawRate };
    if (!fresh && last) {
      last.dx += change.dx;
      last.dz += change.dz;
      last.yaw = clamp(last.yaw + change.yaw, -0.7, 0.7);
    } else if (hit > HARD) {
      const n = again ? Infinity : ++this.count;
      this.pushes.push({ n, at: this.time, ...change });
      this.hitAt = this.time;
      if (again) return hit;
      this.felt.push(this.time);
      this.tell({ n, at: this.time, ...change });
    }
    return hit;
  }

  /** 승부가 난 뒤에는 상대의 상태를 기다리지 않고 AI 가 이어서 몬다 */
  private drive(dt: number, me: CarState): number {
    const { rival, race, track } = this;
    const { car, racer } = rival;
    this.driver ??= new Driver(1, 0, 'normal', track, this.t, track.aside(racer.dist, car.x, car.z));
    if (this.tick++ % AI.think === 0) {
      this.keys = this.driver.think(dt * AI.think, car, track.see(racer.dist, car), [track.see(race.me.dist, me)], racer);
      this.keys.boost = false;
    }
    stepCar(car, this.keys, this.t, dt, this.ground);
    rival.braking = this.keys.brake > 0 || this.keys.handbrake;
    racer.dist = race.course.at(car.x, car.z);
    const hit = crash(me, car);
    if (hit === null) return 0;
    keepInside(me, this.ground);
    keepInside(car, this.ground);
    return hit;
  }

  cars(except?: CarState): CarState[] {
    return this.rivals.map((r) => r.car).filter((c) => c !== except);
  }
  near(s: number): Seen[] {
    const seen = this.track.see(this.rival.racer.dist, this.rival.car);
    return Math.abs(seen.s - s) < 160 ? [seen] : [];
  }
}
