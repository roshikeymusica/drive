import { describe, expect, it } from 'vitest';
import { DRIVERS } from '../src/config/ai';
import { defaultTuning } from '../src/config/tuning';
import { seedFromText } from '../src/core/random';
import { Driver } from '../src/modes/driver';
import { Judge } from '../src/modes/judge';
import { Race } from '../src/modes/race';
import { defaultRules } from '../src/modes/rules';
import { trackOf } from '../src/modes/track';
import { Door, TRIES, Visitor, type End } from '../src/net/door';
import { Party, type PartyEvents } from '../src/net/party';
import { GRACE, PartyField } from '../src/net/partyField';
import { AI_ID, packCars, readCars, readParty, type Row, type RoomState, type Start } from '../src/net/partyWire';
import { PASS_MAX, cleanPass } from '../src/net/wire';
import { createCar, stepCar, type CarInput, type CarState } from '../src/vehicle/physics';
import { Course } from '../src/world/gen/course';
import { WorldGround } from '../src/world/worldGround';
import { Wire } from './line';

const DT = 1 / 120;
const SKEW = [0, 98765.4]; // 두 컴퓨터의 시계는 서로 다르다

// ---- 문
/** 방장의 문 하나에 여러 명이 찾아온다. sent 는 방장이 그 사람에게 보낸 말 전부 */
function gate(o: { password?: string; full?: boolean; locked?: boolean } = {}) {
  let now = 1000;
  const inside: string[] = [];
  const door = new Door({ full: () => !!o.full, admit: (_, who) => inside.push(who.name), version: '1' }, () => now);
  door.password = o.password ?? '';
  door.locked = !!o.locked;
  const visit = (id: string, name = id, v = '1') => {
    const log = { asks: [] as number[], ends: [] as End[], sent: [] as string[], in: false };
    const wire = new Wire(0);
    const [host, guest] = wire.ends;
    const send = host.send.bind(host);
    host.send = (text) => { log.sent.push(text); send(text); };
    door.knock(host);
    const visitor = new Visitor(guest, { name, id, version: v }, { onAsk: (n) => log.asks.push(n), onIn: () => { log.in = true; }, onEnd: (w) => log.ends.push(w) }, () => now);
    const settle = () => { for (let i = 0; i < 6; i++) wire.to(wire.now + 1); };
    settle();
    return { log, pass: (text: string) => { visitor.answer(text); settle(); } };
  };
  return { door, inside, visit, later: (ms: number) => { now += ms; } };
}

describe('문', () => {
  it('비밀번호가 없으면 바로 들어간다', () => {
    const g = gate();
    expect(g.visit('a').log.in).toBe(true);
    expect(g.inside).toEqual(['a']);
  });

  it('맞기 전에는 비밀번호를 묻는 말만 보내고, 맞으면 들어간다', () => {
    const g = gate({ password: '노을 바다' });
    const a = g.visit('a');
    a.pass('노을');
    expect(a.log).toMatchObject({ asks: [TRIES, TRIES - 1], in: false });
    expect(a.log.sent.map((t) => JSON.parse(t))).toEqual([{ t: 'ask', left: TRIES }, { t: 'ask', left: TRIES - 1 }]);
    a.pass('노을 바다');
    expect(a.log.in).toBe(true);
  });

  it('5번 틀리면 끊고, 같은 브라우저는 잠시 다시 못 온다', () => {
    const g = gate({ password: 'x' });
    const a = g.visit('a');
    for (let i = 0; i < TRIES; i++) a.pass(`${i}`);
    expect(a.log.ends).toEqual(['tries']);
    a.pass('x'); // 끊긴 뒤에 맞혀도 소용없다
    const again = g.visit('a');
    expect(again.log).toMatchObject({ asks: [], ends: ['tries'] });
    const other = g.visit('b');
    other.pass('x');
    expect(g.inside).toEqual(['b']);
    g.later(61000);
    g.visit('a').pass('x');
    expect(g.inside).toEqual(['b', 'a']);
  });

  it('ID 를 바꿔 가며 맞혀 볼 수도 없다', () => {
    const g = gate({ password: 'x' });
    for (let k = 0; k < 4; k++) { const v = g.visit(`k${k}`); for (let i = 0; i < TRIES; i++) v.pass('?'); }
    const last = g.visit('new');
    last.pass('x');
    expect(last.log.ends).toEqual(['tries']);
    expect(g.inside).toEqual([]);
  });

  it('잠근 방, 자리가 없는 방, 버전이 다른 사람은 비밀번호를 묻지 않고 돌려보낸다', () => {
    expect(gate({ locked: true, password: 'x' }).visit('a').log).toMatchObject({ asks: [], ends: ['locked'] });
    expect(gate({ full: true, password: 'x' }).visit('a').log).toMatchObject({ asks: [], ends: ['full'] });
    expect(gate().visit('a', 'a', '2').log).toMatchObject({ in: false, ends: ['old'] });
  });

  it('묻기 전에 온 비밀번호나 이상한 말로는 들어갈 수 없다', () => {
    const g = gate({ password: 'x' });
    const [host, guest] = new Wire(0).ends;
    g.door.knock(host);
    guest.onText = () => {};
    for (const t of ['{"t":"pass","text":"x"}', '{"t":"in"}', '[]', 'x', '{"t":"start","at":1}']) host.onText(t);
    expect(g.inside).toEqual([]);
  });

  it('비밀번호는 길이를 자르고 앞뒤 빈칸을 뗀다', () => {
    expect(cleanPass(`  ${'가'.repeat(99)} `)).toBe('가'.repeat(PASS_MAX));
  });
});

// ---- 방
interface Log { states: RoomState[]; gone: string[]; starts: Start[]; hits: number; finishes: [number, number][]; ends: Row[][]; closed: End[]; late: number[]; quits: number[] }
function room(rtt = 20, loss = 0) {
  const wire = new Wire(rtt, loss);
  const logs: Log[] = [];
  const fields: (PartyField | null)[] = [null, null];
  const clock = (i: number) => () => wire.now + SKEW[i]!;
  const make = (i: number, name: string) => {
    const log: Log = logs[i] = { states: [], gone: [], starts: [], hits: 0, finishes: [], ends: [], closed: [], late: [], quits: [] };
    const on: PartyEvents = {
      onState: (s) => log.states.push(s), onGone: (who, why) => log.gone.push(`${who.name} ${why}`), onStart: (s) => log.starts.push(s),
      onHit: (peer, h) => { log.hits++; fields[i]?.hit(peer, h); }, onPacket: (peer, p) => fields[i]?.receive(peer, p),
      onFinish: (car, time) => log.finishes.push([car, time]), onLate: (car) => log.late.push(car), onGiveUp: (car) => log.quits.push(car),
      onEnd: (rows) => log.ends.push(rows), onClosed: (why) => log.closed.push(why),
    };
    return new Party(i === 0, { name, rules: { ...defaultRules(), cars: 4 }, seed: '노을', finish: null, grid: [0], locked: false, secret: false }, on, clock(i));
  };
  const host = make(0, '가');
  const guest = make(1, '나');
  host.admit(wire.ends[0], { name: '나', id: 'b' });
  guest.join(wire.ends[1]);
  const wait = (ms: number, on = [true, true]) => {
    const end = wire.now + ms;
    while (wire.now < end) {
      wire.to(Math.min(end, wire.now + 250));
      [host, guest].forEach((p, i) => { if (on[i]) p.tick(); });
    }
  };
  wait(1500);
  return { wire, host, guest, logs, fields, wait, clock };
}

describe('방', () => {
  it('손님은 번호를 받고 방장의 옵션을 그대로 본다', () => {
    const r = room();
    expect(r.guest.me).toBe(1);
    r.host.set({ rules: { ...r.host.state.rules, cars: 7, goal: 30000 }, grid: [1, 0, AI_ID] });
    r.wait(100);
    expect(r.guest.state).toEqual(r.host.state);
    expect(r.guest.state.members.map((m) => m.name)).toEqual(['가', '나']);
  });

  it('레이스에 영향을 주는 옵션을 바꾸면 다시 준비해야 한다', () => {
    const r = room();
    r.guest.setReady(true);
    r.wait(100);
    expect(r.host.ready).toBe(true);
    r.host.set({ locked: true, secret: true }); // 이것은 레이스와 상관없다
    expect(r.host.ready).toBe(true);
    r.host.set({ seed: '다른 시드' });
    expect(r.host.ready).toBe(false);
    r.guest.setReady(true); // 바뀐 것을 아직 못 본 준비
    r.wait(100);
    expect(r.host.ready).toBe(false);
    r.guest.setReady(true);
    r.wait(100);
    expect(r.host.ready).toBe(true);
  });

  it('둘이 같은 순간에 출발한다', () => {
    const r = room(150, 0.02);
    r.host.set({ grid: [1, 0] });
    r.host.start();
    r.wait(1000);
    const [a, b] = r.logs.map((l) => l.starts[0]!);
    expect(b).toMatchObject(a!);
    expect(Math.abs(r.host.shared() - r.guest.shared())).toBeLessThan(20);
    expect(r.guest.state.racing).toBe(true);
  });

  it('출발 자리가 없는 사람은 방에서 기다린다', () => {
    const r = room();
    r.host.set({ grid: [0] });
    r.host.start();
    r.wait(300);
    expect(r.logs[1]!.starts).toEqual([]);
    expect(r.guest.state.racing).toBe(true);
  });

  it('비밀번호는 방의 상태에 담기지 않고, 이상한 상태는 읽지 않는다', () => {
    const { state } = room().host;
    expect(Object.keys(state).sort()).toEqual(['finish', 'grid', 'locked', 'members', 'racing', 'rev', 'rules', 'secret', 'seed']);
    const read = (s: object) => readParty(JSON.stringify({ t: 'room', you: 1, state: { ...state, ...s } }));
    expect(read({})).not.toBeNull();
    for (const bad of [{ rules: { ...state.rules, cars: 13 } }, { rules: { ...state.rules, ai: 'toString' } }, { rules: { ...state.rules, limit: 1 } }, { grid: [1, 1] }, { grid: [-1] }, { members: [] }, { finish: 1e9 }, { seed: '' }]) expect(read(bad)).toBeNull();
  });

  it('남의 번호를 쓴 말과, 손님이 보낸 방장의 말은 버린다', () => {
    const r = room();
    r.host.set({ grid: [0, 1, AI_ID] });
    r.host.start();
    r.wait(200);
    const say = (m: object) => r.wire.ends[1].send(JSON.stringify(m));
    const before = r.host.state;
    const hit = { t: 'hit', n: 1, at: 1, dx: 1, dz: 0, yaw: 0, to: 0 };
    say({ t: 'finish', car: 0, time: 50 });
    say({ t: 'finish', car: AI_ID, time: 50 });
    say({ ...hit, from: AI_ID });
    say({ t: 'room', you: 0, state: { ...before, seed: '가짜' } });
    say({ t: 'start', at: 1, round: 9, grid: [1] });
    say({ t: 'gone', who: 0, why: 'left' });
    say({ t: 'end', rows: [{ car: 1, time: 1, gap: 0, out: null }] });
    r.wait(200);
    expect(r.logs[0]).toMatchObject({ finishes: [], hits: 0, gone: [], ends: [] });
    expect(r.logs[0]!.starts).toHaveLength(1);
    expect(r.host.state).toEqual(before);
    say({ ...hit, from: 1 });
    say({ t: 'finish', car: 1, time: 50 });
    r.wait(200);
    expect(r.logs[0]).toMatchObject({ finishes: [[1, 50]], hits: 1 });
  });

  it('나간 것과 끊긴 것을 구별하고, 방은 그대로 남는다', () => {
    const a = room();
    a.guest.leave();
    a.wait(300);
    expect(a.logs[0]!.gone).toEqual(['나 left']);
    expect(a.host.state.members).toHaveLength(1);
    const b = room();
    b.wire.cut = true;
    b.wait(4000);
    expect(b.logs[0]!.gone).toEqual([]);
    b.wait(2000);
    expect(b.logs[0]!.gone).toEqual(['나 lost']);
    expect(b.logs[1]!.closed).toEqual(['lost']);
    const c = room();
    c.host.leave();
    c.wait(300);
    expect(c.logs[1]!.closed).toEqual(['left']);
  });

  it('자리를 비운 것이 모두에게 보인다', () => {
    const r = room();
    r.guest.setAway(true);
    r.wait(100);
    expect(r.host.state.members[1]!.away).toBe(true);
    r.host.setAway(true);
    r.wait(100);
    expect(r.guest.state.members.map((m) => m.away)).toEqual([true, true]);
  });
});

describe('차의 상태를 담은 묶음', () => {
  const car = { ...createCar(10, 54000, 0.3), y: 2, vx: 3, vz: 60 };
  const keys: CarInput = { throttle: 1, brake: 0, steer: 0.5, handbrake: false };
  const pack = (n: number) => packCars({ round: 3, seen: 7, time: 123456, cars: Array.from({ length: n }, (_, i) => ({ id: AI_ID + i, car, keys, jump: 2, ghost: i === 1, hitAt: i ? 123400 : -1 })) });
  it('담았다가 그대로 꺼낸다', () => {
    const p = readCars(pack(11))!;
    expect(p).toMatchObject({ round: 3, seen: 7, time: 123456 });
    expect(p.cars).toHaveLength(11);
    expect(p.cars[1]).toMatchObject({ id: AI_ID + 1, jump: 2, ghost: true, hitAt: 123400, keys: { throttle: 1, handbrake: false } });
    expect(p.cars[0]!.hitAt).toBe(-1);
    expect(p.cars[0]!.car.z).toBeCloseTo(54000, 1);
    expect(pack(11).byteLength).toBeLessThan(1000); // 한 번에 보낼 수 있는 크기
  });
  it('이상한 것은 읽지 않는다', () => {
    const cut = pack(2).slice(0, 40);
    const nan = pack(1);
    new DataView(nan).setFloat32(16 + 8, NaN);
    for (const bad of [cut, nan, new ArrayBuffer(0), 'x', null]) expect(readCars(bad)).toBeNull();
  });
});

// ---- 순위
describe('끝과 순위', () => {
  const gaps = (by: Record<number, number>) => (car: number) => by[car] ?? 0;
  it('사람이 모두 들어오면 끝나고, 못 들어온 AI 는 남은 거리로 줄을 세운다', () => {
    const j = new Judge([0, 1, 100, 101], [0, 1], false, 60);
    j.finish(100, 90);
    j.finish(1, 95);
    expect(j.over(96)).toBe(false);
    j.finish(0, 100);
    expect(j.over(100)).toBe(true);
    expect(j.rows(gaps({ 101: 300 })).map((r) => [r.car, r.time, r.gap])).toEqual([[100, 90, 0], [1, 95, 0], [0, 100, 0], [101, null, 300]]);
  });
  it('종료 시간이 되면 답을 기다렸다가 끝나고, 늦은 기록은 치지 않는다', () => {
    const j = new Judge([0, 1, 100], [0, 1], false, 30);
    j.finish(0, 100);
    expect(j.over(131)).toBe(false); // 통과했다는 말이 오는 중일 수 있다
    j.late(1, 130);
    expect(j.over(131)).toBe(true);
    const k = new Judge([0, 1, 100], [0, 1], false, 30);
    k.finish(0, 100);
    expect(k.over(133.5)).toBe(true); // 답이 없으면 3초만 기다린다
    k.finish(1, 131);
    expect(k.rows(gaps({ 1: 5, 100: 2 })).map((r) => r.car)).toEqual([0, 100, 1]);
  });
  it('나간 사람과 포기한 사람은 뒤에 서고, 통과한 뒤에 나간 사람의 기록은 남는다', () => {
    const j = new Judge([0, 1, 2, 100], [0, 1, 2], false, null);
    j.finish(1, 80);
    j.quit(1, 'left');
    j.quit(0, 'gaveup');
    expect(j.over(200)).toBe(false);
    j.quit(2, 'left');
    expect(j.over(200)).toBe(true);
    expect(j.rows(gaps({ 0: 10, 2: 5, 100: 900 })).map((r) => [r.car, r.out])).toEqual([[1, null], [100, null], [0, 'gaveup'], [2, 'left']]);
  });
  it('둘이면 먼저 들어온 쪽이 이긴다. 늦게 도착한 더 빠른 기록도 친다', () => {
    const j = new Judge([0, 1], [0, 1], true, null);
    j.finish(0, 100);
    expect(j.over(100.01)).toBe(false);
    j.finish(1, 99.99);
    expect(j.over(100.1)).toBe(true);
    expect(j.rows(() => 1).map((r) => r.car)).toEqual([1, 0]);
  });
  it('둘이 겨루다 한쪽이 포기하면 상대가 바로 이기고, 나가면 남은 사람은 계속 달린다', () => {
    const j = new Judge([0, 1], [0, 1], true, null);
    j.quit(0, 'gaveup');
    expect(j.over(5)).toBe(true);
    expect(j.rows(() => 1)[0]!.car).toBe(1);
    const k = new Judge([0, 1], [0, 1], true, null);
    k.quit(1, 'left');
    expect(k.over(5)).toBe(false);
    k.finish(0, 90);
    expect(k.over(90)).toBe(true);
  });
});

// ---- 같이 달리기
const seed = seedFromText('road51');
const ground = new WorldGround(seed, true);
const course = new Course(ground.terrain.road);
const tuning = defaultTuning();

/** 두 컴퓨터에서 따로 계산하는 레이스. 사람도 AI 운전사가 몬다 */
function race(rtt: number, loss: number, ais: number, seconds: number, each: (t: number, w: { fields: PartyField[]; cars: CarState[]; races: Race[]; logs: Log[] }) => void) {
  const r = room(rtt, loss);
  const grid = [0, 1, ...Array.from({ length: ais }, (_, i) => AI_ID + i)];
  r.host.set({ grid });
  r.wait(300);
  r.host.start();
  r.wait(3600 - 500);
  const at = r.logs[0]!.starts[0]!.at;
  const parties = [r.host, r.guest];
  const races = parties.map((p) => new Race(course, false, grid.indexOf(p.me), 60));
  const slots = races.map((x) => x.slot);
  const cars = slots.map((p) => ({ ...createCar(p.x, p.z, p.heading), y: ground.height(p.x, p.z) }));
  const fields = parties.map((p, i) => r.fields[i] = new PartyField(races[i]!, ground, tuning, {
    grid, me: p.me, host: i === 0, level: 'easy', seed, crash: true, name: (id) => `${id}`, tell: (peer, h) => p.hit(peer, h),
  }));
  races.forEach((x, i) => x.begin(slots[i]!));
  const track = trackOf(course);
  const drivers = cars.map((c, i) => new Driver(50 + i, 0, 'normal', track, tuning, track.aside(0, c.x, c.z)));
  const keys: CarInput[] = cars.map(() => ({ throttle: 0, brake: 0, steer: 0, handbrake: true }));
  const done = cars.map(() => 0);
  const aiAt = [0, 0];
  let n = 0;
  const from = r.wire.now;
  // 화면은 1초에 60번이고 서로 어긋나 있다
  for (let f = 0; f < (seconds + 3) * 120; f++) {
    const i = f % 2;
    r.wire.to(from + f * (1000 / 120));
    if (n++ % 30 === 0) parties.forEach((p) => p.tick());
    const p = parties[i]!;
    const x = races[i]!;
    const time = p.shared();
    const since = (time - at) / 1000;
    const steps = f === i ? 0 : 2;
    for (let k = 0; k < steps; k++) {
      const go = x.phase === 'racing';
      if (done[i]!++ % 4 === 0 && go) keys[i] = drivers[i]!.think(DT * 4, cars[i]!, track.see(x.me.dist, cars[i]!), fields[i]!.near(x.me.dist), x.me);
      const held = x.control(keys[i]!, cars[i]!);
      stepCar(cars[i]!, held, tuning, DT, ground);
      x.step(DT, cars[i]!, held);
      fields[i]!.step(DT, cars[i]!);
    }
    if (x.phase === 'countdown') x.left = Math.max(1e-6, -since);
    else x.time = Math.max(0, since);
    fields[i]!.sync(time);
    const withAi = i === 0 && time - aiAt[i]! >= 50;
    if (withAi) aiAt[i] = time;
    p.cast(1 - i, fields[i]!.packet(1 - i, time, cars[i]!, x.control(keys[i]!, cars[i]!), withAi));
    if (i === 1 && since > 0) each(since, { fields, cars, races, logs: r.logs });
  }
  return { ...r, fields, cars, races };
}

describe('사람 둘과 AI 가 같이 달리기', () => {
  for (const [rtt, loss] of [[20, 0], [80, 0.02], [150, 0.02]] as const) {
    it(`지연 ${rtt}ms, 손실 ${loss * 100}%: 서로의 화면에서 모든 차가 비슷한 자리에 있다`, () => {
      const off: number[] = [];
      let early = 0;
      const r = race(rtt, loss, 6, 25, (t, { fields, cars, logs }) => {
        const [host, guest] = fields as [PartyField, PartyField];
        if (t < GRACE) early = logs[0]!.hits + logs[1]!.hits;
        for (let k = 0; k < 6; k++) {
          const a = host.byId(AI_ID + k)!.car;
          const b = guest.byId(AI_ID + k)!.car;
          off.push(Math.hypot(a.x - b.x, a.z - b.z));
        }
        off.push(Math.hypot(host.byId(1)!.car.x - cars[1]!.x, host.byId(1)!.car.z - cars[1]!.z));
        off.push(Math.hypot(guest.byId(0)!.car.x - cars[0]!.x, guest.byId(0)!.car.z - cars[0]!.z));
      });
      off.sort((a, b) => a - b);
      const at = (q: number) => off[Math.floor(off.length * q)]!;
      console.log(`${rtt}ms: 어긋남 절반 ${at(0.5).toFixed(2)} m, 95% ${at(0.95).toFixed(2)} m, 최대 ${at(0.9999).toFixed(2)} m, 충돌 알림 ${r.logs.map((l) => l.hits)}`);
      expect(early).toBe(0);
      expect(r.races.every((x) => x.me.dist > 500)).toBe(true);
      expect(at(0.5)).toBeLessThan(1);
      expect(at(0.95)).toBeLessThan(3);
      expect(r.fields[1]!.rivals.map((x) => x.name)).toContain(DRIVERS[0]!.name);
    });
  }
  for (const [rtt, loss] of [[20, 0], [80, 0.02], [150, 0.02]] as const) for (const target of [0, AI_ID]) {
    it(`지연 ${rtt}ms, 손실 ${loss * 100}%: 손님이 ${target ? '방장의 AI' : '방장'}를 들이받으면 양쪽이 한 번씩만 밀린다`, () => {
      let at = 0;
      let was = { hit: 0, pushed: 0 };
      const best = { hit: 0, pushed: 0 };
      const off: number[] = [];
      const r = race(rtt, loss, 1, 14, (t, { fields, cars }) => {
        const real = target ? fields[0]!.byId(target)!.car : cars[0]!;
        const shown = fields[1]!.byId(target)!.car;
        const me = cars[1]!;
        if (t > 9 && !at) {
          at = t;
          // 8m 뒤에서 12m/s 더 빠르게 따라붙는다
          const v = Math.hypot(shown.vx, shown.vz);
          const [sin, cos] = [shown.vx / v, shown.vz / v];
          Object.assign(me, { ...shown, x: shown.x - sin * 8, z: shown.z - cos * 8, vx: sin * (v + 12), vz: cos * (v + 12), heading: Math.atan2(sin, cos), yawRate: 0 });
          was = { hit: v + 12, pushed: Math.hypot(real.vx, real.vz) };
        }
        if (!at) return;
        if (t < at + 1.5) {
          best.hit = Math.max(best.hit, was.hit - Math.hypot(me.vx, me.vz));
          best.pushed = Math.max(best.pushed, Math.hypot(real.vx, real.vz) - was.pushed);
        } else off.push(Math.hypot(real.x - shown.x, real.z - shown.z));
      });
      off.sort((a, b) => a - b);
      const notes = r.logs.map((l) => l.hits);
      console.log(`${rtt}ms → ${target}: 들이받은 차 -${best.hit.toFixed(1)}, 밀린 차 +${best.pushed.toFixed(1)} m/s, 알림 ${notes}, 그 뒤 어긋남 최대 ${off.at(-1)!.toFixed(2)} m`);
      expect(best.hit).toBeGreaterThan(3);
      expect(best.pushed).toBeGreaterThan(3);
      expect(best.pushed).toBeLessThan(16);
      expect(off.at(-1)!).toBeLessThan(2.5);
    });
  }

  it('나간 사람의 차는 바로 없어지고 나머지는 그대로 달린다', () => {
    let left = false;
    const r = race(80, 0, 2, 6, (t, { fields, races }) => {
      if (t > 4 && !left) {
        left = true;
        fields[0]!.remove(1);
        expect(races[0]!.racers).toHaveLength(3);
      }
    });
    expect(r.fields[0]!.byId(1)).toBeNull();
    expect(r.fields[0]!.rivals).toHaveLength(2);
  });
});
