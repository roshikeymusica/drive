import type { Tuning } from '../config/tuning';
import type { Seen } from '../modes/driver';
import type { Rival, Rivals } from '../modes/field';
import type { Race } from '../modes/race';
import { trackOf, type Track } from '../modes/track';
import { crash, keepInside } from '../vehicle/crash';
import type { CarState, Ground } from '../vehicle/physics';
import { Contact, GHOST, Remote, Wire, type Bump, type Own } from './remote';
import type { Hit, Snapshot } from './wire';

const COLOR = [0.05, 0.22, 0.6] as const;

/** Duel 에서 겨루는 친구의 차 */
export class FriendField implements Rivals {
  readonly rivals: readonly Rival[];
  readonly track: Track;
  /** 복귀한 횟수 */
  jump = 0;
  /** 연결이 느려서 충돌을 끈 판인지 */
  slow = false;
  private readonly other: Remote;
  private readonly own: Own = { car: null!, hitAt: -1 };
  private readonly wire = new Wire();
  private readonly contact: Contact;
  private time = 0;
  private hits: Hit[] = [];
  private ghost = 0;

  constructor(private readonly race: Race, private readonly ground: Ground, t: Tuning, name: string, tell: (h: Bump) => void) {
    this.track = trackOf(race.course);
    this.other = new Remote(race, ground, t, { name, color: COLOR }, race.course.grid(1 - race.slotIndex));
    this.contact = new Contact(this.own, this.other, this.wire, ground, tell);
    this.rivals = [this.other.rival];
  }

  receive(s: Snapshot): void {
    this.other.receive(s);
  }
  hit(h: Hit): void {
    this.hits.push(h);
  }
  /** 내가 복귀했다 */
  jumped(): void {
    this.jump = (this.jump + 1) & 255;
    this.ghost = GHOST;
  }
  /** 상대가 알린 충돌 가운데 마지막으로 처리한 번호 */
  get seen(): number {
    return this.wire.seen;
  }
  /** 내 차가 마지막으로 부딪힌 시각 */
  get hitAt(): number {
    return this.own.hitAt;
  }
  /** 내 쪽 사정으로 충돌을 꺼 두었는지. 상대에게도 알린다 */
  get closed(): boolean {
    return this.ghost > 0 || (this.other.last !== null && this.other.stale);
  }

  sync(time: number): void {
    this.time = time;
    if (this.race.phase !== 'done') this.other.sync(time);
  }

  step(dt: number, me: CarState): number {
    const { other, contact } = this;
    this.own.car = me;
    this.time += dt * 1000;
    if (this.race.phase === 'done') {
      other.drive(dt, me);
      const { car } = other.rival;
      const hit = crash(me, car);
      if (hit === null) return 0;
      keepInside(me, this.ground);
      keepInside(car, this.ground);
      return hit;
    }
    this.ghost = Math.max(0, this.ghost - dt);
    other.step(dt);
    contact.check(this.closed || !!other.last?.ghost || this.slow);
    let most = 0;
    for (const h of this.hits.splice(0)) {
      if (h.n <= this.wire.seen) continue;
      this.wire.seen = h.n;
      most = Math.max(most, contact.feel(h, this.time));
    }
    return Math.max(most, contact.touch(this.time));
  }

  cars(except?: CarState): CarState[] {
    return this.rivals.map((r) => r.car).filter((c) => c !== except);
  }
  near(s: number): Seen[] {
    const seen = this.other.see();
    return Math.abs(seen.s - s) < 160 ? [seen] : [];
  }
}
