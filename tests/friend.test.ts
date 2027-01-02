import { describe, expect, it } from 'vitest';
import { defaultTuning } from '../src/config/tuning';
import { clamp, wrapAngle } from '../src/core/math';
import { seedFromText } from '../src/core/random';
import { Race } from '../src/modes/race';
import { FriendField } from '../src/net/friendField';
import { Session, type End, type Link } from '../src/net/session';
import { HIT_MAX, cleanName, packSnapshot, readMsg, readSnapshot, type Snapshot } from '../src/net/wire';
import { crash, keepInside } from '../src/vehicle/crash';
import { createCar, stepCar, type CarInput, type CarState } from '../src/vehicle/physics';
import { Course } from '../src/world/gen/course';
import { WorldGround } from '../src/world/worldGround';

const DT = 1 / 120;
const START = 50000;

/** 지연과 손실을 흉내 내는 선. 시간은 test 가 돌린다 */
class Wire {
  now = START;
  cut = false;
  private seq = 0;
  private salt = 7;
  private queue: { at: number; seq: number; run: () => void }[] = [];
  private order = [0, 0];
  readonly ends: [Link, Link];
  /** rtt: 왕복 지연(ms), loss: 잃어버리는 비율 */
  constructor(public rtt: number, readonly loss = 0) {
    const make = (i: 0 | 1): Link => ({
      onText: () => {}, onFast: () => {}, onClose: () => {},
      // 꼭 가는 길은 잃어버리면 다시 보내느라 늦고, 순서를 지킨다
      send: (text) => {
        const at = this.order[i] = Math.max(this.order[i]!, this.now + this.delay() + (this.rand() < this.loss ? this.rtt + 50 : 0));
        this.put(at, () => this.ends[1 - i]!.onText(text));
      },
      fast: (data) => { if (this.rand() >= this.loss) this.put(this.now + this.delay(), () => this.ends[1 - i]!.onFast(data)); },
      close: () => {},
    });
    this.ends = [make(0), make(1)];
  }
  rand(): number {
    this.salt = (this.salt * 48271) % 2147483647;
    return this.salt / 2147483647;
  }
  private delay(): number {
    return (this.rtt / 2) * (0.9 + this.rand() * 0.3);
  }
  private put(at: number, run: () => void): void {
    if (!this.cut) this.queue.push({ at, seq: this.seq++, run });
  }
  to(now: number): void {
    for (;;) {
      const next = this.queue.filter((q) => q.at <= now).sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
      if (!next) break;
      this.queue.splice(this.queue.indexOf(next), 1);
      this.now = next.at;
      next.run();
    }
    this.now = now;
  }
}

const SKEW = [0, 123456.7]; // 두 컴퓨터의 시계는 서로 다르다
interface Log { open: (string | null)[]; starts: number[]; ends: End[]; maps: string[] }
function talk(wire: Wire, versions = ['1', '1'], names = ['가', '나']) {
  const logs: Log[] = [];
  const fields: (FriendField | null)[] = [null, null];
  const sessions = [0, 1].map((i) => {
    const log: Log = { open: [], starts: [], ends: [], maps: [] };
    logs.push(log);
    return new Session(wire.ends[i]!, i === 0, { name: names[i]!, seed: '노을', version: versions[i]! }, {
      onOpen: (s) => log.open.push(s), onMap: (s) => log.maps.push(s), onReady: () => {}, onStart: (at) => log.starts.push(at),
      onHit: (h) => fields[i]?.hit(h), onSnapshot: (s) => fields[i]?.receive(s),
      onFinish: () => {}, onBehind: () => {}, onGiveUp: () => {}, onEnd: (w) => log.ends.push(w),
    }, () => wire.now + SKEW[i]!);
  });
  const wait = (ms: number, on = [true, true]) => {
    const end = wire.now + ms;
    while (wire.now < end) {
      wire.to(Math.min(end, wire.now + 250));
      sessions.forEach((s, i) => { if (on[i]) s.tick(); });
    }
  };
  return { sessions, logs, fields, wait };
}

// 충돌 사례들은 이 시드의 855m 부터 이어지는 길(왼쪽 커브 다음에 오른쪽 커브)에 맞춰 짰다
const seed = seedFromText('road51');
const ground = new WorldGround(seed, true);
const course = new Course(ground.terrain.road);
const tuning = defaultTuning();

interface Spot { s: number; d: number; v: number }
type Plan = (t: number) => { d: number; throttle: number };
const put = ({ s, d, v }: Spot): CarState => {
  const p = course.spot(s, d);
  return { ...createCar(p.x, p.z, p.heading), y: ground.height(p.x, p.z), vx: Math.sin(p.heading) * v, vz: Math.cos(p.heading) * v };
};
/** 차로를 따라 달리는 단순한 운전 */
const steer = (c: CarState, { d, throttle }: ReturnType<Plan>): CarInput => {
  const p = course.spot(course.at(c.x, c.z) + 22, d);
  return { throttle, brake: 0, handbrake: false, steer: clamp(wrapAngle(Math.atan2(p.x - c.x, p.z - c.z) - c.heading) * 4, -1, 1) };
};
const away = (a: CarState, b: CarState): [number, number] => {
  const d = (c: CarState) => course.road.nearest(c.x, c.z, 60)!.d;
  return [course.at(a.x, a.z) - course.at(b.x, b.z), d(a) - d(b)];
};
const speedGap = (a: CarState, b: CarState) => Math.hypot(a.vx - b.vx, a.vz - b.vz);

/** 한 컴퓨터에서 둘 다 계산했을 때. 이것과 얼마나 비슷한지 본다 */
function ideal(spots: [Spot, Spot], plans: [Plan, Plan], seconds: number) {
  const cars = spots.map(put);
  const kick = [0, 0];
  for (let t = 0; t < seconds; t += DT) {
    cars.forEach((c, i) => stepCar(c, steer(c, plans[i]!(t)), tuning, DT, ground));
    const was = cars.map((c) => ({ ...c }));
    if (crash(cars[0]!, cars[1]!) !== null) cars.forEach((c) => keepInside(c, ground));
    cars.forEach((c, i) => { kick[i] = Math.max(kick[i]!, speedGap(c, was[i]!)); });
  }
  return { cars, kick };
}

/** 두 컴퓨터에서 따로 계산한다. 화면은 1초에 60번, 서로 어긋나 있다 */
function race(rtt: number, loss: number, spots: [Spot, Spot], plans: [Plan, Plan], seconds: number, during?: (t: number, w: { wire: Wire; fields: FriendField[]; cars: CarState[]; sessions: Session[] }) => void) {
  const wire = new Wire(rtt, loss);
  const { sessions, logs, fields, wait } = talk(wire);
  wait(3000);
  sessions[0]!.start();
  wait(3600 + 500);
  const begin = logs[0]!.starts[0]! + 2000;
  const cars = spots.map(put);
  const races = cars.map((c, i) => {
    const r = new Race(course, true, i === 0 ? 1 : 0);
    fields[i] = new FriendField(r, ground, tuning, '친구', (h) => { told[i]!.push(Math.hypot(h.dx, h.dz)); sessions[i]!.hit(h); });
    r.begin(c);
    r.phase = 'racing';
    return r;
  });
  const told: number[][] = [[], []];
  const phys = [begin, begin];
  const out = {
    cars, told, races, fields: fields as FriendField[], sessions,
    /** 한 번의 계산에서 내 차의 속도가 가장 크게 바뀐 양 */
    kick: [0, 0],
    /** 화면에서 상대 차가 속도와 다르게 움직인 거리의 최댓값과, 앞뒤로 떤 횟수 */
    slip: [0, 0], shakes: [0, 0],
    /** 상대가 계산한 자리와 내 화면의 자리 차이 */
    gap: [0, 0], deep: 0, crashes: [0, 0],
  };
  const past: { time: number; x: number; z: number }[][] = [[], []];
  const seen: typeof past = [[], []];
  const shown: (CarState | null)[] = [null, null];
  const lastSlip = [0, 0];
  for (let n = 0; n < seconds * 120; n++) {
    wire.to(begin + n * DT * 1000);
    if (n % 30 === 0) sessions.forEach((s) => s.tick());
    for (const i of [0, 1]) {
      if ((n + i) % 2) continue;
      const f = out.fields[i]!;
      const me = cars[i]!;
      const time = sessions[i]!.shared();
      let keys = steer(me, plans[i]!((phys[i]! - begin) / 1000));
      while (phys[i]! + DT * 1000 <= time) {
        phys[i]! += DT * 1000;
        keys = steer(me, plans[i]!((phys[i]! - begin) / 1000));
        stepCar(me, keys, tuning, DT, ground);
        races[i]!.step(DT, me, keys);
        const was = { ...me };
        if (f.step(DT, me) > 1.5) out.crashes[i]!++;
        out.kick[i] = Math.max(out.kick[i]!, speedGap(was, me));
        past[i]!.push({ time: sessions[0]!.shared(phys[i]! - sessions[0]!.shared(0)), x: me.x, z: me.z });
      }
      f.sync(phys[i]!);
      f.slow = sessions[i]!.slow;
      sessions[i]!.snapshot({ time: phys[i]!, car: me, keys, jump: f.jump, ghost: f.closed, seen: f.seen, hitAt: f.hitAt });
      const other = f.rivals[0]!.car;
      const old = shown[i];
      if (old && n > 20) {
        const side = (other.x - old.x - ((other.vx + old.vx) / 2) * DT * 2) * Math.cos(other.heading) - (other.z - old.z - ((other.vz + old.vz) / 2) * DT * 2) * Math.sin(other.heading);
        out.slip[i] = Math.max(out.slip[i]!, Math.hypot(other.x - old.x - ((other.vx + old.vx) / 2) * DT * 2, other.z - old.z - ((other.vz + old.vz) / 2) * DT * 2));
        if (Math.abs(side) > 0.03 && Math.abs(lastSlip[i]!) > 0.03 && side * lastSlip[i]! < 0) out.shakes[i]!++;
        lastSlip[i] = side;
      }
      shown[i] = { ...other };
      if (n > 20) seen[i]!.push({ time: phys[i]!, x: other.x, z: other.z });
      const rail = ground.rail(me.x, me.z, me.y);
      out.deep = Math.max(out.deep, rail?.depth ?? 0);
    }
    during?.(n * DT, { wire, fields: out.fields, cars, sessions });
  }
  // 같은 시각에 상대가 실제로 있던 자리와 견준다
  for (const i of [0, 1]) for (const p of seen[i]!) {
    const real = past[1 - i]!;
    const at = (p.time - real[0]!.time) / (DT * 1000);
    const a = real[Math.floor(at)];
    const b = real[Math.floor(at) + 1];
    const k = at % 1;
    if (a && b) out.gap[i] = Math.max(out.gap[i]!, Math.hypot(a.x + (b.x - a.x) * k - p.x, a.z + (b.z - a.z) * k - p.z));
  }
  return out;
}

describe('친구와의 충돌', () => {
  const LINES: [number, number][] = [[20, 0], [80, 0], [150, 0], [20, 0.02], [80, 0.02], [150, 0.02]];
  const AT = 855;
  const CASES: { name: string; spots: [Spot, Spot]; plans: [Plan, Plan]; seconds: number }[] = [
    { name: '나란히 비비기', seconds: 5, spots: [{ s: AT + 0, d: -1.75, v: 38 }, { s: AT + 0.6, d: -5.25, v: 38 }], plans: [() => ({ d: -1.75, throttle: 0.6 }), (t) => ({ d: t < 3 ? -2.2 : -6, throttle: 0.6 })] },
    { name: '뒤에서 박기', seconds: 3, spots: [{ s: AT + 15, d: -5.25, v: 22 }, { s: AT + 0, d: -5.1, v: 40 }], plans: [() => ({ d: -5.25, throttle: 0.3 }), () => ({ d: -5.25, throttle: 0.3 })] },
    { name: '갑자기 끼어들며 스치기', seconds: 3, spots: [{ s: AT + 3.6, d: -1.75, v: 40 }, { s: AT + 0, d: -5.25, v: 42 }], plans: [() => ({ d: -1.75, throttle: 0.5 }), (t) => ({ d: t < 0.35 ? -5.25 : t < 0.9 ? 4 : -7, throttle: 0.5 })] },
    { name: '가드레일로 밀기', seconds: 5, spots: [{ s: AT + 0, d: -8.5, v: 35 }, { s: AT + 0.4, d: -5, v: 35 }], plans: [() => ({ d: -8.5, throttle: 0.6 }), (t) => ({ d: t < 3 ? -10 : -3, throttle: 0.6 })] },
  ];
  for (const c of CASES) {
    it(c.name, () => {
      const best = ideal(c.spots, c.plans, c.seconds);
      for (const [rtt, loss] of LINES) {
        const r = race(rtt, loss, c.spots, c.plans, c.seconds);
        const where = `${c.name} ${rtt}ms ${loss * 100}%`;
        if (import.meta.env.VITE_SHOW) console.log(where, JSON.stringify({ kick: r.kick, slip: r.slip, shakes: r.shakes, gap: r.gap, deep: r.deep, told: r.told.map((x) => x.length), v: r.cars.map((x) => Math.hypot(x.vx, x.vz)), ideal: best.cars.map((x) => Math.hypot(x.vx, x.vz)), top: best.kick, off: r.cars.map((x, i) => away(x, best.cars[i]!)) }, (_, v) => (typeof v === 'number' ? +v.toFixed(2) : v)));
        for (const i of [0, 1]) {
          // 튕겨 날아가지 않는다: 한 번에 받는 충격이 한 컴퓨터에서 계산한 것보다 크지 않다
          expect(r.kick[i], where).toBeLessThan(best.kick[i]! * 1.1 + 1);
          // 한쪽만 밀리지 않는다: 둘 다 같은 빠르기로 비슷한 자리에서 끝난다
          expect(r.kick[i], where).toBeGreaterThan(best.kick[i]! * 0.6);
          expect(speedGap(r.cars[i]!, best.cars[i]!), where).toBeLessThan(2.5);
          const [s, d] = away(r.cars[i]!, best.cars[i]!);
          expect(Math.abs(s), where).toBeLessThan(5);
          expect(Math.abs(d), where).toBeLessThan(1.2);
          // 떨지 않는다: 화면의 상대 차가 속도와 다르게 움직이지 않는다
          expect(r.slip[i], where).toBeLessThan(0.1);
          expect(r.shakes[i], where).toBe(0);
          expect(r.gap[i], where).toBeLessThan(1);
        }
        expect(r.deep, where).toBeLessThan(0.05);
      }
    });
  }
});

describe('충돌을 잠깐 끄기', () => {
  const straight: [Plan, Plan] = [() => ({ d: -1.75, throttle: 0.5 }), () => ({ d: -5.25, throttle: 0.5 })];
  const beside: [Spot, Spot] = [{ s: 900, d: -1.75, v: 35 }, { s: 900, d: -5.25, v: 35 }];
  /** 상대 차로로 밀고 들어간다 */
  const shove: [Plan, Plan] = [() => ({ d: -3.5, throttle: 0.5 }), () => ({ d: -3.5, throttle: 0.5 })];

  it('복귀한 직후에는 양쪽 다 꺼지고, 떨어진 뒤에야 켜진다', () => {
    const r = race(80, 0.02, beside, shove, 1.3, (t, w) => { if (t === 0) w.fields[1]!.jumped(); });
    expect(r.told).toEqual([[], []]);
    expect(r.kick).toEqual([0, 0]);
    // 1.5초가 지나도 겹쳐 있으면 켜지 않는다
    const long = race(80, 0, beside, shove, 3, (t, w) => { if (t === 0) w.fields[1]!.jumped(); });
    expect(long.kick).toEqual([0, 0]);
  });
  it('복귀하면 화면의 상대 차도 미끄러지지 않고 바로 옮겨진다', () => {
    let after = 0;
    race(80, 0, beside, straight, 2, (t, { cars, fields }) => {
      if (Math.abs(t - 1) < DT / 2) {
        Object.assign(cars[1]!, put({ s: 880, d: -5.25, v: 0 }));
        fields[1]!.jumped();
      }
      if (Math.abs(t - 1.2) < DT / 2) after = Math.hypot(fields[0]!.rivals[0]!.car.x - cars[1]!.x, fields[0]!.rivals[0]!.car.z - cars[1]!.z);
    });
    expect(after).toBeLessThan(0.3);
  });
  it('소식이 끊긴 동안에는 충돌하지 않고, 다시 이어지면 이어서 달린다', () => {
    const r = race(80, 0, beside, [() => ({ d: -3.5, throttle: 0.5 }), (t) => ({ d: t < 2 ? -3.5 : -10, throttle: 0.5 })], 5, (t, { wire }) => { wire.cut = t < 2; });
    expect(r.kick).toEqual([0, 0]);
    for (const i of [0, 1]) expect(Math.hypot(r.fields[i]!.rivals[0]!.car.x - r.cars[1 - i]!.x, r.fields[i]!.rivals[0]!.car.z - r.cars[1 - i]!.z)).toBeLessThan(1);
  });
  it('왕복 지연이 200ms 를 넘는 상태가 이어지면 양쪽 다 끄고, 빨라져도 그 판에는 다시 켜지 않는다', () => {
    const r = race(260, 0, beside, [straight[0], (t) => ({ d: t < 6 ? -5.25 : 0, throttle: 0.5 })], 9, (t, { wire }) => { if (t > 4) wire.rtt = 40; });
    expect(r.sessions.map((s) => s.slow)).toEqual([true, true]);
    expect(r.kick).toEqual([0, 0]);
  });
  it('잠깐 느려진 것으로는 끄지 않는다', () => {
    const r = race(80, 0, beside, straight, 5, (t, { wire }) => { wire.rtt = t > 1 && t < 2 ? 400 : 80; });
    expect(r.sessions.map((s) => s.slow)).toEqual([false, false]);
  });
});

describe('친구와의 대화', () => {
  it('인사를 나누면 이름과 방장의 시드를 안다', () => {
    const { sessions, logs, wait } = talk(new Wire(80), ['1', '1'], ['  로시\n키 ', '   ']);
    wait(500);
    expect(logs.map((l) => l.open)).toEqual([[null], ['노을']]);
    expect(sessions.map((s) => s.peerName)).toEqual(['익명', '로시키']);
  });
  it('시계가 달라도 같은 순간에 출발한다', () => {
    for (const rtt of [20, 80, 150]) {
      const wire = new Wire(rtt, 0.02);
      const { sessions, logs, wait } = talk(wire);
      wait(5000);
      sessions[0]!.start();
      wait(1000);
      const left = sessions.map((s, i) => logs[i]!.starts[0]! - s.shared());
      expect(Math.abs(left[0]! - left[1]!)).toBeLessThan(rtt * 0.1 + 1);
      expect(left[1]).toBeGreaterThan(2000);
    }
  });
  it('버전이 다르면 양쪽 다 알려 준다', () => {
    const { logs, wait } = talk(new Wire(80), ['1', '2']);
    wait(500);
    expect(logs.map((l) => l.ends)).toEqual([['old'], ['old']]);
  });
  it('5초 넘게 소식이 없으면 끊긴 것으로 본다', () => {
    const wire = new Wire(80);
    const { logs, wait } = talk(wire);
    wait(1000);
    wire.cut = true;
    wait(4500);
    expect(logs.map((l) => l.ends)).toEqual([[], []]);
    wait(1000);
    expect(logs.map((l) => l.ends)).toEqual([['lost'], ['lost']]);
  });
  it('내 컴퓨터가 멈췄다 깨어나도 상대가 남아 있으면 끊지 않는다', () => {
    const wire = new Wire(80);
    const { logs, wait } = talk(wire);
    wait(1000);
    wait(4000, [true, false]);
    wait(2000);
    expect(logs[1]!.ends).toEqual([]);
  });
  it('나가면 바로 알린다', () => {
    const { sessions, logs, wait } = talk(new Wire(80));
    wait(500);
    sessions[1]!.leave();
    wait(300);
    expect(logs[0]!.ends).toEqual(['left']);
  });
  it('손님의 말로는 맵이나 출발이 정해지지 않는다', () => {
    const wire = new Wire(20);
    const { logs, wait } = talk(wire);
    wait(500);
    wire.ends[1].send(JSON.stringify({ t: 'map', seed: 'x' }));
    wire.ends[1].send(JSON.stringify({ t: 'start', at: 0, round: 1 }));
    wait(500);
    expect(logs[0]).toMatchObject({ maps: [], starts: [] });
  });
});

describe('받은 값 확인하기', () => {
  it('이름은 12글자로 자르고, 비었거나 보이지 않는 글자뿐이면 익명이다', () => {
    expect(cleanName('가나다라마바사아자차카타파하')).toBe('가나다라마바사아자차카타');
    expect([...cleanName('🚗'.repeat(20))]).toHaveLength(12);
    for (const bad of ['', '   ', '\u200b\u202e', '\u3164', 5, null, undefined, {}]) expect(cleanName(bad)).toBe('익명');
    expect(cleanName('a\u202eb')).toBe('ab');
  });
  it('이상한 말은 버리고, 충돌의 세기는 자른다', () => {
    for (const bad of ['', 'x', 'null', '[]', '{}', '{"t":"start","at":"1","round":1}', '{"t":"finish","time":null}', '{"t":"finish","time":-3}', '{"t":"hit","n":1}', '{"t":"map","seed":""}', `{"t":"map","seed":"${'a'.repeat(2000)}"}`, 5, null]) expect(readMsg(bad)).toBeNull();
    const h = readMsg('{"t":"hit","n":1,"at":5,"dx":120,"dz":90,"yaw":9}');
    expect(h).toMatchObject({ dx: HIT_MAX * 0.8, dz: HIT_MAX * 0.6, yaw: 0.7 });
  });
  it('차의 상태는 보낸 그대로 읽히고, 범위를 벗어나면 버린다', () => {
    const s: Snapshot = { round: 3, time: 123456.5, car: { ...put({ s: 500, d: -3, v: 30 }), boost: 2.5, drifting: true }, keys: { throttle: 1, brake: 0, steer: -0.5, handbrake: true }, jump: 2, ghost: true, seen: 300, hitAt: -1 };
    const back = readSnapshot(packSnapshot(s))!;
    expect(back).toMatchObject({ round: 3, time: 123456.5, jump: 2, ghost: true, seen: 300, hitAt: -1, keys: s.keys });
    expect(back.car.x).toBeCloseTo(s.car.x, 2);
    expect(back.car).toMatchObject({ boost: 2.5, drifting: true, grounded: s.car.grounded });
    for (const bad of [{ x: NaN }, { vx: 500 }, { z: Infinity }, { boost: 99 }]) expect(readSnapshot(packSnapshot({ ...s, car: { ...s.car, ...bad } }))).toBeNull();
    for (const bad of [new ArrayBuffer(3), 'x', null, new Uint8Array(84)]) expect(readSnapshot(bad)).toBeNull();
  });
});
