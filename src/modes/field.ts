import { AI, DRIVERS, type Level } from '../config/ai';
import type { Tuning } from '../config/tuning';
import { hash } from '../core/random';
import { crash, keepInside } from '../vehicle/crash';
import { createCar, stepCar, type CarInput, type CarState, type Ground } from '../vehicle/physics';
import { Driver, type Seen } from './driver';
import type { Race, Racer } from './race';
import { trackOf, type Track } from './track';
import type { Pose } from '../world/gen/course';

/** 상대 차 한 대. before 는 직전 물리 상태로, 화면에서 그 사이를 이어 그린다 */
export interface Rival {
  readonly name: string;
  readonly color: readonly [number, number, number];
  readonly racer: Racer;
  car: CarState;
  before: CarState;
  braking: boolean;
}
interface AiRival extends Rival { readonly driver: Driver }

/** 같이 달리는 상대들. AI 일 수도, 친구일 수도 있다 */
export interface Rivals {
  readonly rivals: readonly Rival[];
  readonly track: Track;
  /** me 는 플레이어의 차. 다른 차와 부딪히면 여기서 밀린다. 내가 부딪힌 빠르기를 돌려준다 */
  step(dt: number, me: CarState): number;
  /** 그 근처를 달리는 상대 차들 */
  near(s: number): Seen[];
  cars(except?: CarState): CarState[];
}

export interface FieldOptions {
  /** AI 마다의 출발 자리. 이것을 정하면 이름도 맵과 무관하게 늘 DRIVERS 순서대로다. 없으면 내 자리만 비우고 앞에서부터 채운다 */
  slots?: readonly number[];
  /** 차끼리 부딪히는지 */
  crash?: boolean;
  /** 출발하고 이만큼은 부딪히지 않는다 (초) */
  grace?: number;
  /** 다른 컴퓨터가 계산하는 차들. AI 가 보고 피한다. 충돌은 부르는 쪽에서 따로 계산한다 */
  others?: () => readonly Rival[];
}

/** 꺼졌던 충돌은 이만큼 떨어진 뒤에 켠다 (m) */
const APART = 5.2;
const HANDBRAKE: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: true };

/** AI 차들. 화면과 무관해서 그대로 테스트한다. 아무리 멀리 있어도 똑같은 물리로 달린다 */
export class Field implements Rivals {
  readonly rivals: readonly AiRival[];
  readonly track: Track;
  private readonly keys: CarInput[];
  private readonly slow: number[];
  /** 0번은 플레이어 */
  private readonly seen: Seen[];
  private tick = 0;
  /** AI 마다 복귀한 횟수 */
  readonly jumps: number[];
  /** 충돌을 꺼 둔 사이에 겹친 쌍 */
  private readonly mixed = new Set<string>();

  constructor(
    private readonly race: Race, private readonly ground: Ground,
    private readonly t: Tuning, seed: number, level: Level, count: number = AI.count,
    private readonly options: FieldOptions = {},
  ) {
    const { slots } = options;
    this.track = trackOf(race.course);
    const order = DRIVERS.map((who, i) => ({ who, at: hash(seed, i, 0, 905) })).sort((a, b) => a.at - b.at);
    const mine = race.slotIndex;
    this.rivals = Array.from({ length: count }, (_, i): AiRival => {
      const pose = race.course.grid(slots?.[i] ?? (i < mine ? i : i + 1));
      const racer = race.join();
      const car = this.put(pose);
      racer.place(car);
      const d = this.track.aside(racer.dist, car.x, car.z);
      return { ...(slots ? DRIVERS[i]! : order[i % order.length]!.who), racer, driver: new Driver(seed, i, level, this.track, t, d), car, before: { ...car }, braking: true };
    });
    this.keys = this.rivals.map(() => HANDBRAKE);
    this.slow = this.rivals.map(() => 0);
    this.jumps = this.rivals.map(() => 0);
    this.seen = Array.from({ length: count + 1 }, () => ({ s: 0, d: 0, v: 0 }));
  }

  private put(p: Pose): CarState {
    return { ...createCar(p.x, p.z, p.heading), y: this.ground.height(p.x, p.z) };
  }

  step(dt: number, me: CarState): number {
    const { race, rivals, seen, t, ground } = this;
    const go = race.phase === 'racing' || race.phase === 'done';
    this.track.see(race.me.dist, me, seen[0]);
    rivals.forEach((r, i) => this.track.see(r.racer.dist, r.car, seen[i + 1]));
    const others = this.options.others?.() ?? [];
    seen.length = rivals.length + 1 + others.length;
    others.forEach((r, i) => { seen[rivals.length + 1 + i] = this.track.see(r.racer.dist, r.car); });

    rivals.forEach((r, i) => {
      Object.assign(r.before, r.car);
      if (!go) this.keys[i] = HANDBRAKE;
      else if ((this.tick + i) % AI.think === 0) {
        this.keys[i] = r.driver.think(dt * AI.think, r.car, seen[i + 1]!, seen.filter((_, k) => k !== i + 1 && Math.abs(seen[k]!.s - seen[i + 1]!.s) < 160), r.racer);
      }
      const keys = this.keysOf(i);
      r.braking = keys.brake > 0 || keys.handbrake;
      stepCar(r.car, keys, t, dt, ground);
      if (go) {
        r.racer.step(dt, race.time, r.car, keys);
        this.rescue(r, i, dt, me);
      }
    });
    this.tick++;
    return this.collide(me);
  }

  /** 플레이어의 차와 지금 겹쳐 있는 AI 는 한 번 떨어질 때까지 부딪히지 않는다 */
  part(): void {
    this.rivals.forEach((_, i) => this.mixed.add(`0,${i + 1}`));
  }

  /** AI 가 지금 누르고 있는 것 */
  keysOf(i: number): CarInput {
    return this.rivals[i]!.racer.stall > 0 ? HANDBRAKE : this.keys[i]!;
  }

  near(s: number): Seen[] {
    return this.seen.filter((o, i) => i > 0 && Math.abs(o.s - s) < 160);
  }

  /** 막히거나 거꾸로 선 차는 플레이어의 R 과 같은 규칙으로 복귀한다 */
  private rescue(r: AiRival, i: number, dt: number, me: CarState): void {
    const lost = r.racer.finish === null && r.racer.stall === 0 && this.seen[i + 1]!.v < 3;
    this.slow[i] = lost ? this.slow[i]! + dt : 0;
    if (this.slow[i]! < AI.stuck) return;
    this.slow[i] = 0;
    const pose = this.race.respawn(r.racer, [me, ...this.cars(r.car), ...(this.options.others?.() ?? []).map((o) => o.car)]);
    if (!pose) return;
    r.car = { ...this.put(pose), boost: r.car.boost };
    r.before = { ...r.car };
    this.jumps[i]!++;
    r.driver.reset(this.track.aside(r.racer.dist, pose.x, pose.z));
  }

  /** 복귀할 자리를 고를 때 피해야 하는 차들 */
  cars(except?: CarState): CarState[] {
    return this.rivals.map((r) => r.car).filter((c) => c !== except);
  }

  private collide(me: CarState): number {
    if (this.options.crash === false) return 0;
    const all = [me, ...this.rivals.map((r) => r.car)];
    const { race, mixed } = this;
    const closed = race.phase === 'racing' && race.time < (this.options.grace ?? 0);
    const touched = new Set<CarState>();
    let mine = 0;
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      if (closed || mixed.size) {
        const key = `${i},${j}`;
        const close = Math.hypot(all[i]!.x - all[j]!.x, all[i]!.z - all[j]!.z) < APART;
        if (!close) mixed.delete(key);
        else if (closed) mixed.add(key);
        if (closed || mixed.has(key)) continue;
      }
      const hit = crash(all[i]!, all[j]!);
      if (hit === null) continue;
      touched.add(all[i]!).add(all[j]!);
      if (i === 0) mine = Math.max(mine, hit);
    }
    for (const c of touched) keepInside(c, this.ground);
    return mine;
  }
}
