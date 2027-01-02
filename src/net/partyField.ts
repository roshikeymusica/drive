import { DRIVERS, type Level } from '../config/ai';
import type { Tuning } from '../config/tuning';
import type { Seen } from '../modes/driver';
import { Field, type Rival, type Rivals } from '../modes/field';
import type { Race } from '../modes/race';
import { trackOf, type Track } from '../modes/track';
import type { CarInput, CarState, Ground } from '../vehicle/physics';
import { Contact, GHOST, Remote, Wire, type Own } from './remote';
import { AI_ID, type Knock, type Packet, type PacketCar } from './partyWire';

/** 출발하고 이만큼은 충돌을 끈다 (초) */
export const GRACE = 3;
/** 사람의 차 색. AI 와 빨강(내 차)과는 다르다 */
const COLORS = [[0.9, 0.9, 0.95], [0.02, 0.35, 0.75], [0.95, 0.75, 0.05], [0.05, 0.45, 0.15], [0.5, 0.1, 0.6], [0.95, 0.35, 0.05], [0.05, 0.6, 0.65], [0.85, 0.2, 0.5], [0.3, 0.2, 0.1], [0.45, 0.65, 0.1], [0.1, 0.1, 0.4], [0.5, 0.5, 0.5]] as const;

interface Options {
  /** 출발 자리 순서대로 적은 차의 번호 */
  grid: readonly number[];
  me: number;
  /** AI 를 계산하는 컴퓨터인지 */
  host: boolean;
  level: Level | null;
  seed: number;
  crash: boolean;
  name: (id: number) => string;
  /** 부딪혔다고 그 사람에게 알린다 */
  tell: (peer: number, h: Omit<Knock, 't'>) => void;
}
interface Mine extends Own { id: number }
const DT = 1 / 120;
const LONGEST = 6; // 이보다 오래 멈췄으면 그만큼만 이어서 계산한다 (초). 5초면 모두와 연결이 끊긴다
const PARKED: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: true };

/** 내 차의 상태를 보내는 간격: [이 거리까지(m), 간격(ms)]. 부딪힐 수 있는 차에게는 화면마다, 멀면 덜 자주 보낸다 */
const EVERY = [[15, 14], [60, 30], [Infinity, 62]] as const;

/** 한 사람의 컴퓨터와 이어진 것. 그 컴퓨터가 계산하는 차들과 주고받은 충돌. sentAt 은 마지막으로 보낸 때 */
interface Side { wire: Wire; hits: Knock[]; slow: boolean; sentAt: number }

/**
 * 여러 컴퓨터가 나눠 계산하는 레이스의 차들. 사람은 자기 차만, 방장은 AI 까지 계산하고,
 * 나머지는 받은 상태로 예측한다(Remote). 혼자면 AI 만 있는 Field 와 같다.
 */
export class PartyField implements Rivals {
  rivals: readonly Rival[];
  readonly track: Track;
  /** 내가 복귀한 횟수 */
  jump = 0;
  private readonly ai: Field | null;
  private readonly remotes = new Map<number, { remote: Remote; peer: number }>();
  private readonly ids = new Map<Rival, number>();
  private readonly own: Mine[];
  private readonly contacts = new Map<string, Contact>();
  private readonly sides = new Map<number, Side>();
  private ghost = 0;
  /** 내가 자리를 비웠는지. 내 차는 그 자리에 서 있고 아무와도 부딪히지 않는다 */
  away = false;
  private time = 0;

  constructor(private readonly race: Race, ground: Ground, t: Tuning, private readonly o: Options) {
    this.track = trackOf(race.course);
    const { grid, me } = o;
    const people = grid.filter((id) => id !== me && id < AI_ID);
    const ais = grid.filter((id) => id >= AI_ID).sort((a, b) => a - b);
    const add = (id: number, peer: number, who: Pick<Rival, 'name' | 'color'>) => {
      const remote = new Remote(race, ground, t, who, race.course.grid(grid.indexOf(id)));
      this.remotes.set(id, { remote, peer });
      this.ids.set(remote.rival, id);
      if (!this.sides.has(peer)) this.sides.set(peer, { wire: new Wire(), hits: [], slow: false, sentAt: -Infinity });
    };
    // 번호는 12를 넘을 수 있으니, 이번 판에서 몇 번째 사람인지로 색을 정한다. 모두의 화면에서 같다
    const order = grid.filter((id) => id < AI_ID).sort((a, b) => a - b);
    for (const id of people) add(id, id, { name: o.name(id), color: COLORS[order.indexOf(id)]! });
    const alone = people.length === 0;
    this.ai = o.host && ais.length && o.level ? new Field(race, ground, t, o.seed, o.level, ais.length, {
      slots: ais.map((id) => grid.indexOf(id)), crash: o.crash, ...(!alone && { grace: GRACE, others: () => this.present }),
    }) : null;
    this.ai?.rivals.forEach((r, i) => this.ids.set(r, AI_ID + i));
    if (!o.host) for (const id of ais) add(id, 0, DRIVERS[id - AI_ID]!);
    this.rivals = [...[...this.remotes.values()].map((r) => r.remote.rival), ...(this.ai?.rivals ?? [])];
    this.own = [{ id: me, car: null!, hitAt: -1 }, ...(this.ai?.rivals ?? []).map((r, i) => ({ id: AI_ID + i, car: r.car, hitAt: -1 }))];
    for (const mine of this.own) for (const [id, { remote, peer }] of this.remotes) {
      this.contacts.set(`${mine.id},${id}`, new Contact(mine, remote, this.sides.get(peer)!.wire, ground, (b) => o.tell(peer, { ...b, to: id, from: mine.id })));
    }
  }

  /** AI 가 보고 피할 사람들. 자리를 비웠거나 소식이 끊긴 차는 부딪히지 않으니 그냥 지나간다 */
  private get present(): Rival[] {
    return [...this.remotes.values()].filter(({ remote }) => !remote.stale).map((r) => r.remote.rival);
  }
  idOf(r: Rival): number {
    return this.ids.get(r)!;
  }
  byId(id: number): Rival | null {
    return this.rivals.find((r) => this.ids.get(r) === id) ?? null;
  }

  receive(peer: number, p: Packet): void {
    for (const c of p.cars) {
      const r = this.remotes.get(c.id);
      if (r?.peer === peer) r.remote.receive({ ...c, time: p.time, seen: p.seen });
    }
  }
  hit(peer: number, h: Knock): void {
    this.sides.get(peer)?.hits.push(h);
  }
  setSlow(peer: number): void {
    const side = this.sides.get(peer);
    if (side) side.slow = true;
  }
  jumped(): void {
    this.jump = (this.jump + 1) & 255;
    this.ghost = GHOST;
  }
  /** 나간 사람의 차를 없앤다. 이미 통과한 차는 순위에 남는다 */
  remove(peer: number): void {
    for (const [id, r] of [...this.remotes]) if (r.peer === peer) {
      this.remotes.delete(id);
      for (const mine of this.own) this.contacts.delete(`${mine.id},${id}`);
      this.rivals = this.rivals.filter((x) => x !== r.remote.rival);
      if (r.remote.rival.racer.finish === null) this.race.drop(r.remote.rival.racer);
    }
    this.sides.delete(peer);
  }

  /** 그 사람에게 내 상태를 보낼 때가 됐는지. 보낼 때마다 부르고, 꼭 보내야 하면 must 로 알린다 */
  due(peer: number, now: number, me: CarState, must = false): boolean {
    const side = this.sides.get(peer);
    const them = this.remotes.get(peer)?.remote.rival.car;
    if (!side || !them) return false;
    const gap = Math.hypot(them.x - me.x, them.z - me.z);
    if (!must && now - side.sentAt < EVERY.find(([to]) => gap < to)![1]) return false;
    side.sentAt = now;
    return true;
  }

  /** 그 사람에게 보낼 상태. withAi 면 내가 계산하는 AI 도 담는다 */
  packet(peer: number, time: number, car: CarState, keys: CarInput, withAi: boolean): Omit<Packet, 'round'> {
    const mine = this.own[0]!;
    const them = this.remotes.get(peer)?.remote;
    // 그 사람의 소식이 끊겨서 내 쪽에서 충돌을 껐으면 그것도 알린다
    const ghost = this.closed || (!!them?.last && them.stale);
    const still = this.away ? { ...car, vx: 0, vy: 0, vz: 0, yawRate: 0 } : car;
    const cars: PacketCar[] = [{ id: mine.id, car: still, keys: this.away ? PARKED : keys, jump: this.jump, ghost, hitAt: mine.hitAt }];
    if (withAi) this.ai?.rivals.forEach((r, i) => {
      cars.push({ id: AI_ID + i, car: r.car, keys: this.ai!.keysOf(i), jump: this.ai!.jumps[i]!, ghost: false, hitAt: this.own[i + 1]!.hitAt });
    });
    return { time, seen: this.sides.get(peer)?.wire.seen ?? 0, cars };
  }

  /** 내 쪽 사정으로 내 차의 충돌을 꺼 두었는지. 상대에게도 알린다 */
  private get closed(): boolean {
    return this.ghost > 0 || this.away;
  }

  /** 화면이 멈췄던 동안의 AI 를 출발한 뒤 until 초까지 이어서 계산한다. 그래서 내가 자리를 비워도 AI 는 손해가 없다 */
  catchUp(until: number, me: CarState): void {
    const { race, away } = this;
    if (!this.ai) return;
    this.away = true;
    race.time = Math.max(race.time, until - LONGEST);
    while (race.time + DT <= until) {
      race.time += DT;
      this.step(DT, me);
    }
    this.away = away;
    this.ai.part();
  }

  sync(time: number): void {
    this.time = time;
    for (const { remote } of this.remotes.values()) remote.sync(time);
  }

  step(dt: number, me: CarState): number {
    const { race, own } = this;
    this.time += dt * 1000;
    this.ghost = Math.max(0, this.ghost - dt);
    // 자리를 비운 내 차는 AI 도 보지 않는다
    let most = this.ai?.step(dt, this.away ? { ...me, x: me.x + 1e4 } : me) ?? 0;
    if (!this.remotes.size) return most;
    own[0]!.car = me;
    this.ai?.rivals.forEach((r, i) => { own[i + 1]!.car = r.car; }); // 복귀하면 다른 객체가 된다
    for (const { remote } of this.remotes.values()) {
      // 소식이 끊긴 채 끝난 판의 차는 그 자리에 서지 않고 이어서 달린다
      if (this.over && remote.stale) remote.drive(dt, me);
      else remote.step(dt);
    }
    const off = !this.o.crash || race.phase === 'countdown' || race.time < GRACE;
    for (const [id, { remote, peer }] of this.remotes) for (const mine of own) {
      const side = this.sides.get(peer)!;
      this.contacts.get(`${mine.id},${id}`)!.check(off || side.slow || remote.stale || !!remote.last?.ghost || (mine.id === this.o.me && this.closed));
    }
    for (const side of this.sides.values()) for (const h of side.hits.splice(0)) {
      if (h.n <= side.wire.seen) continue;
      side.wire.seen = h.n;
      const pushed = this.contacts.get(`${h.to},${h.from}`)?.feel(h, this.time) ?? 0;
      if (h.to === this.o.me) most = Math.max(most, pushed);
    }
    for (const mine of own) for (const id of this.remotes.keys()) {
      const hit = this.contacts.get(`${mine.id},${id}`)!.touch(this.time);
      if (mine.id === this.o.me) most = Math.max(most, hit);
    }
    return most;
  }
  /** 순위가 정해졌는지 */
  over = false;

  cars(except?: CarState): CarState[] {
    return this.rivals.map((r) => r.car).filter((c) => c !== except);
  }
  near(s: number): Seen[] {
    return [...(this.ai?.near(s) ?? []), ...[...this.remotes.values()].map((r) => r.remote.see()).filter((o) => !this.ai && Math.abs(o.s - s) < 160)];
  }
}
