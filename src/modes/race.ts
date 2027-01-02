import { RACE } from '../config/race';
import type { CarInput, CarState } from '../vehicle/physics';
import { DriftBoost } from './boost';
import type { Course, Pose } from '../world/gen/course';
import { LANE, LANE_WIDTH } from '../world/gen/width';

export type Phase = 'ready' | 'countdown' | 'racing' | 'done';

/** 순위를 정할 때 필요한 것 */
export interface Progress {
  /** 출발선에서 길을 따라 간 거리 */
  dist: number;
  /** 결승선을 통과한 기록. 아직이면 null */
  finish: number | null;
}

/** 먼저 통과한 차가 앞이고, 아직 못 들어온 차끼리는 더 멀리 간 차가 앞이다 */
export function ahead(a: Progress, b: Progress): boolean {
  if (a.finish !== null || b.finish !== null) return (a.finish ?? Infinity) < (b.finish ?? Infinity);
  return a.dist > b.dist;
}

export const rankOf = (me: Progress, all: readonly Progress[]): number => 1 + all.filter((o) => o !== me && ahead(o, me)).length;

export function formatTime(t: number): string {
  const c = Math.floor(t * 100 + 1e-6);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${Math.floor(c / 6000)}:${two(Math.floor(c / 100) % 60)}.${two(c % 100)}`;
}

/** 레이스에 나온 차 한 대의 진행과 복귀 패널티 */
export class Racer implements Progress {
  dist = 0;
  finish: number | null = null;
  /** 시동이 걸릴 때까지 남은 시간 */
  stall = 0;
  readonly boost = new DriftBoost();
  /** 이미 받은 충전 발판의 번호 */
  readonly taken = new Set<number>();

  constructor(private readonly course: Course) {}

  place(car: { x: number; z: number }): void {
    this.dist = this.course.at(car.x, car.z);
    this.finish = null;
    this.stall = 0;
    this.boost.reset();
    this.taken.clear();
  }

  step(dt: number, time: number, car: CarState, keys: CarInput): void {
    this.boost.step(dt, car, !!keys.boost);
    this.stall = Math.max(0, this.stall - dt);
    const was = this.dist;
    this.dist = this.course.at(car.x, car.z);
    this.stepOnPad(car);
    const { length } = this.course;
    if (this.finish === null && this.dist >= length && was < length) {
      // 계산 한 번 사이의 어디쯤에서 통과했는지까지 나눠 잰다
      this.finish = time - dt * ((this.dist - length) / (this.dist - was));
    }
  }

  /** 발판 하나는 한 번만 받는다. 누가 받아도 다른 차에게는 그대로 남아 있다 */
  private stepOnPad(car: CarState): void {
    if (!car.grounded) return;
    this.course.pads.forEach((pad, i) => {
      if (Math.abs(this.dist - pad.s) > RACE.pad.halfLength || this.taken.has(i)) return;
      const p = this.course.spot(this.dist, pad.d);
      // 바퀴 한쪽만 걸쳐도 밟은 것으로 친다
      if (Math.hypot(car.x - p.x, car.z - p.z) < RACE.pad.halfWidth + 0.8 && this.boost.refill(car)) this.taken.add(i);
    });
  }

  /** 도로 위로 복귀할 자리. 시동이 꺼져 있는 동안에는 다시 할 수 없다(null) */
  respawn(d = this.course.freeLanes(this.dist - 1, [-LANE, LANE])[0]!): Pose | null {
    if (this.stall > 0) return null;
    this.stall = RACE.stall;
    // 복귀로 앞서 나갈 수 없게 조금 뒤에 놓는다
    return this.course.spot(this.dist - 1, d);
  }
}

/** 한 판의 흐름: 준비 → 카운트다운 → 레이스 → 끝. 화면과 무관해서 그대로 테스트한다 */
export class Race {
  phase: Phase = 'ready';
  /** 출발까지 남은 시간 */
  left = 0;
  /** 출발한 뒤 지난 시간 */
  time = 0;
  gaveUp = false;
  /** 내가 들어오기 전에 종료 시간이 됐는지 */
  timeUp = false;
  readonly me: Racer;
  readonly racers: Racer[];

  /** Duel 의 승자. 누구든 먼저 통과하거나, 내가 포기하면 정해진다 */
  winner: Racer | null = null;

  /**
   * duel 이면 둘이 맨 앞줄에 나란히 서고, 먼저 통과한 차가 나오는 순간 끝난다.
   * seat 는 내 출발 자리의 번호, limit 은 첫 차가 통과한 뒤 레이스가 끝날 때까지의 시간(초)이다. null 이면 끝내지 않는다.
   */
  constructor(readonly course: Course, readonly duel = false, private readonly seat: number | null = null, private readonly limit: number | null = null) {
    this.me = new Racer(course);
    this.racers = [this.me];
  }

  /** 내 출발 자리: 맨 뒷줄 가운데, Duel 은 맨 앞줄 가운데. 다른 모드는 seat 로 정한다 */
  get slot(): Pose {
    return this.course.grid(this.slotIndex);
  }
  get slotIndex(): number {
    return this.seat ?? (this.duel ? 1 : RACE.columns * (RACE.rows - 1) + 1);
  }

  /** 상대 차 한 대를 더한다 */
  join(): Racer {
    const r = new Racer(this.course);
    this.racers.push(r);
    return r;
  }

  /** 나간 차를 뺀다 */
  drop(r: Racer): void {
    const i = this.racers.indexOf(r);
    if (i > 0) this.racers.splice(i, 1);
  }

  /** 다른 차와 가장 덜 겹치는 차로로 복귀한다. 비어 있으면 늘 같은 차로다 */
  respawn(who: Racer, others: readonly { x: number; z: number }[] = []): Pose | null {
    let lane: number | undefined;
    let most = -1;
    for (const d of this.course.freeLanes(who.dist - 1, [-LANE, -LANE - LANE_WIDTH, -LANE + LANE_WIDTH, LANE])) {
      const p = this.course.spot(who.dist - 1, d);
      const room = Math.min(6, ...others.map((o) => Math.hypot(o.x - p.x, o.z - p.z)));
      if (room <= most) continue;
      most = room;
      lane = d;
    }
    return who.respawn(lane);
  }

  begin(car: { x: number; z: number }): void {
    this.phase = 'countdown';
    this.left = RACE.countdown;
    this.time = 0;
    this.gaveUp = this.timeUp = false;
    this.winner = null;
    this.me.place(car);
  }

  /** keys 는 control 을 거친 입력 */
  step(dt: number, car: CarState, keys: CarInput): void {
    if (this.phase === 'countdown') {
      this.left -= dt;
      if (this.left > 1e-9) return;
      this.left = 0;
      this.phase = 'racing';
      return;
    }
    // 끝난 뒤에도 남은 차들은 계속 달린다
    if (this.phase !== 'racing') {
      if (this.phase !== 'done') return;
      this.time += dt;
      if (this.gaveUp) this.me.dist = this.course.at(car.x, car.z);
      else this.me.step(dt, this.time, car, keys);
      return;
    }
    this.time += dt;
    this.me.step(dt, this.time, car, keys);
    if (this.me.finish !== null) this.phase = 'done';
  }

  giveUp(): void {
    if (this.phase !== 'racing' && this.phase !== 'countdown') return;
    this.gaveUp = true;
    this.phase = 'done';
    if (this.duel) this.winner = this.racers.find((r) => r !== this.me) ?? null;
  }

  /** 연결이 끊겨 승자 없이 끝낸다 */
  abort(): void {
    this.gaveUp = true;
    this.winner = null;
    this.phase = 'done';
  }

  /** 모든 차를 한 번씩 계산한 뒤에 부른다. 같은 계산에서 둘 다 들어오면 기록으로 가린다 */
  settle(): void {
    if (this.phase === 'racing' && this.closing === 0) {
      this.timeUp = true;
      this.phase = 'done';
    }
    if (!this.duel || this.winner || (this.phase !== 'racing' && this.phase !== 'done')) return;
    for (const r of this.racers) if (r.finish !== null && (!this.winner || ahead(r, this.winner))) this.winner = r;
    if (this.winner) this.phase = 'done';
  }

  /** 종료 시간까지 남은 시간(초). 아직 아무도 통과하지 않았거나 제한이 없으면 null */
  get closing(): number | null {
    const first = Math.min(...this.racers.map((r) => r.finish ?? Infinity));
    return this.limit === null || first === Infinity ? null : Math.max(0, first + this.limit - this.time);
  }

  /** 지금 낼 수 있는 입력만 남긴다. 포기한 차는 그 자리에 선다 */
  control(keys: CarInput, car: Pick<CarState, 'forwardSpeed'>): CarInput {
    if (this.phase === 'racing' && this.me.stall === 0) return keys;
    if (this.phase === 'done' && car.forwardSpeed > 3) return { throttle: 0, brake: 1, steer: keys.steer, handbrake: false };
    return { throttle: 0, brake: 0, steer: this.phase === 'done' ? 0 : keys.steer, handbrake: true };
  }

  get rank(): number {
    return rankOf(this.me, this.racers);
  }
  get remaining(): number {
    return Math.max(0, this.course.length - this.me.dist);
  }
}
