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
import { Blacklist, Shut } from '../src/net/bans';
import { addressesOf, ipKey, isPublic, type Addresses } from '../src/net/address';
import type { Dialer } from '../src/net/dial';
import { MAX_PEOPLE, Party, type PartyEvents } from '../src/net/party';
import { GRACE, PartyField } from '../src/net/partyField';
import { AI_ID, packCars, readCars, readParty, type Row, type RoomState, type Start } from '../src/net/partyWire';
import { PASS_MAX, cleanPass } from '../src/net/wire';
import { createCar, stepCar, type CarInput, type CarState } from '../src/vehicle/physics';
import { Course } from '../src/world/gen/course';
import { WorldGround } from '../src/world/worldGround';
import type { Link } from '../src/net/door';
import { START, Wire } from './line';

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
interface Log { states: RoomState[]; gone: string[]; starts: Start[]; hits: number; finishes: [number, number][]; ends: Row[][]; closed: (End | 'kicked')[]; late: number[]; quits: number[] }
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
    return new Party(i === 0, { name, rules: { ...defaultRules(), cars: 4 }, seed: '노을', finish: null, grid: [0], locked: false, secret: false }, on, { now: clock(i) });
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

// ---- 여러 명
/** 서로 직접 잇는 방. 길은 아무 때나 막을 수 있다. 시간은 wait 로만 간다 */
function crowd(n: number, o: { rtt?: number; loss?: number; blocked?: [number, number][]; password?: string } = {}) {
  const { rtt = 20, loss = 0 } = o;
  let now = START;
  const wires = new Map<string, Wire>();
  const blocked = new Set((o.blocked ?? []).map(([a, b]) => `${Math.min(a, b)}-${Math.max(a, b)}`));
  const key = (a: number, b: number) => `${Math.min(a, b)}-${Math.max(a, b)}`;
  const dead = new Set<number>();
  const logs: Log[] = [];
  /** 닫으면 저쪽에도 닫힌 것이 보인다 */
  const string = (a: number, b: number) => {
    const w = new Wire(rtt, loss);
    w.now = now;
    wires.set(`${key(a, b)}#${wires.size}`, w);
    w.ends.forEach((e, i) => { e.close = () => { setTimeout0(() => w.ends[1 - i]!.onClose()); }; });
    return w;
  };
  const later: { at: number; run: () => void }[] = [];
  const setTimeout0 = (run: () => void) => later.push({ at: now + rtt + 200, run });
  const offers = new Map<string, { done: (l: Link | null) => void; w: Wire }>();
  const dial = (me: number): Dialer => (offer, say, done) => {
    let over = false;
    const finish = (l: Link | null) => { if (!over) { over = true; done(l); } };
    const tag = `${me}:${offers.size}`;
    if (offer) {
      const w = new Wire(rtt, loss);
      offers.set(tag, { done: finish, w });
      say(JSON.stringify({ tag, me }));
      later.push({ at: now + 3000, run: () => finish(null) });
    }
    return {
      hear: (text) => {
        const m = JSON.parse(text) as { tag?: string; me: number; ok?: string };
        if (m.tag) {
          if (blocked.has(key(me, m.me))) return;
          const w = string(me, m.me);
          Object.assign(offers.get(m.tag)!, { w });
          say(JSON.stringify({ ok: m.tag, me }));
          finish(w.ends[1]);
        } else if (m.ok) finish(offers.get(m.ok)!.w.ends[0]);
      },
      close: () => { over = true; },
    };
  };
  const parties: Party[] = [];
  const make = (i: number) => {
    const log: Log = logs[i] = { states: [], gone: [], starts: [], hits: 0, finishes: [], ends: [], closed: [], late: [], quits: [] };
    parties[i] = new Party(i === 0, { name: `${i}`, rules: defaultRules(), seed: '노을', finish: null, grid: [0], locked: false, secret: !!o.password }, {
      onState: (s) => log.states.push(s), onGone: (who, why) => { log.gone.push(`${who.name} ${why}`); judges[i]?.quit(who.id, 'left'); fields[i]?.remove(who.id); }, onStart: (s) => log.starts.push(s),
      onHit: (peer, h) => { log.hits++; fields[i]?.hit(peer, h); }, onPacket: (peer, p) => { got.add(`${peer}>${i}`); fields[i]?.receive(peer, p); },
      onFinish: (car, time) => { log.finishes.push([car, time]); judges[i]?.finish(car, time); }, onLate: (car, at) => { log.late.push(car); judges[i]?.late(car, at); }, onGiveUp: (car) => log.quits.push(car),
      onEnd: (rows) => log.ends.push(rows), onClosed: (why) => log.closed.push(why),
    }, { now: () => now + i * 54321.5, dial: dial(i) });
  };
  const got = new Set<string>();
  const fields: PartyField[] = [];
  const judges: Judge[] = [];
  const run = (ms: number) => {
    for (const end = now + ms; now < end;) {
      const step = Math.min(10, end - now);
      now += step;
      for (const [k, w] of wires) {
        const [a, b] = k.split('#')[0]!.split('-').map(Number) as [number, number];
        w.cut = dead.has(a) || dead.has(b) || blocked.has(key(a, b));
        w.to(now);
      }
      for (const l of later.filter((x) => x.at <= now)) { later.splice(later.indexOf(l), 1); l.run(); }
      if (now % 250 < step) parties.forEach((p, i) => { if (!dead.has(i)) p.tick(); });
    }
  };
  make(0);
  const enter = (i: number, to = 0) => {
    make(i);
    const w = string(to, i);
    parties[i]!.join(w.ends[1]);
    parties[to]!.admit(w.ends[0], { name: `${i}`, id: `id${i}` });
  };
  for (let i = 1; i < n; i++) { enter(i); run(300); }
  run(4000);
  return { parties, logs, run, enter, dead, got, fields, judges, block: (a: number, b: number) => blocked.add(key(a, b)), open: (a: number, b: number) => blocked.delete(key(a, b)) };
}
type Crowd = ReturnType<typeof crowd>;
/** 이 사람들이 모두 같은 방장과 같은 방을 보고 있는지 */
function agree(c: Crowd, who: number[], host: number) {
  for (const i of who) {
    expect(c.logs[i]!.closed).toEqual([]);
    expect(c.parties[i]!.state).toEqual(c.parties[host]!.state);
  }
  expect(c.parties[host]!.state.members.map((m) => m.id)).toEqual(who);
  expect(who.filter((i) => c.parties[i]!.host)).toEqual([host]);
}

describe('여러 사람', () => {
  it('모두 서로 직접 이어지고 같은 방을 본다', () => {
    const c = crowd(MAX_PEOPLE);
    agree(c, Array.from({ length: 12 }, (_, i) => i), 0);
    for (const p of c.parties) expect(p.others.every((id) => p.direct(id))).toBe(true);
  });

  it('12명이 달리는 중에 몇 명이 나가고 꺼지고 추방돼도 나머지는 같은 방에 있다', async () => {
    const c = crowd(12, { rtt: 80, loss: 0.02, blocked: [[1, 2], [3, 4], [5, 11]] });
    c.parties[0]!.set({ grid: Array.from({ length: 12 }, (_, i) => i) });
    c.parties[0]!.start();
    c.run(1000);
    c.parties[2]!.leave();
    c.dead.add(7).add(8);
    await c.parties[0]!.kick(4);
    c.run(7000);
    agree(c, [0, 1, 3, 5, 6, 9, 10, 11], 0);
    for (const i of [1, 5, 11]) expect([...c.logs[i]!.gone].sort()).toEqual(['2 left', '4 kicked', '7 lost', '8 lost']);
    c.parties[11]!.finish(11, 70);
    c.run(500);
    for (const i of [0, 1, 3, 5, 6, 9, 10]) expect(c.logs[i]!.finishes).toEqual([[11, 70]]);
  });

  it('차의 색은 모두에게 같고 서로 다르다. 번호가 12를 넘어도 그렇다', () => {
    const grid = [0, 5, 12, 17, 24, 3];
    const seen = grid.map((me) => {
      const x = new Race(course, false, grid.indexOf(me), 60);
      const f = new PartyField(x, ground, tuning, { grid, me, host: me === 0, level: null, seed, crash: true, name: String, tell: () => {} });
      return Object.fromEntries(f.rivals.map((r) => [f.idOf(r), r.color.join()]));
    });
    for (const id of grid) expect(new Set(seen.filter((_, i) => grid[i] !== id).map((s) => s[id])).size).toBe(1);
    expect(new Set(seen.flatMap((s) => Object.values(s))).size).toBe(grid.length);
  });

  it('막힌 쌍은 방장이 전하고, 나머지는 직접 간다', () => {
    const c = crowd(4, { blocked: [[1, 2]] });
    expect(c.parties[1]!.direct(2)).toBe(false);
    expect(c.parties[1]!.direct(3)).toBe(true);
    c.parties[0]!.set({ grid: [0, 1, 2, 3] });
    c.parties[0]!.start();
    c.run(300);
    const keys: CarInput = { throttle: 1, brake: 0, steer: 0, handbrake: false };
    for (const p of c.parties) for (const id of p.others) p.cast(id, { time: 1, seen: 0, cars: [{ id: p.me, car: createCar(0, 0, 0), keys, jump: 0, ghost: false, hitAt: -1 }] });
    c.parties[1]!.hit(2, { n: 1, at: 1, dx: 1, dz: 0, yaw: 0, to: 2, from: 1 });
    c.parties[2]!.finish(2, 77);
    c.run(300);
    expect(c.got.size).toBe(12);
    expect(c.logs.map((l) => l.hits)).toEqual([0, 0, 1, 0]);
    for (const i of [0, 1, 3]) expect(c.logs[i]!.finishes).toEqual([[2, 77]]);
  });

  it('달리는 중에 직접 이은 길이 막혀도 방장을 거쳐 이어진다', () => {
    const c = crowd(3);
    c.parties[0]!.set({ grid: [0, 1, 2] });
    c.parties[0]!.start();
    c.block(1, 2);
    c.run(4000);
    expect(c.parties[1]!.direct(2)).toBe(false);
    c.parties[1]!.finish(1, 60);
    c.run(200);
    expect(c.logs[2]!.finishes).toEqual([[1, 60]]);
    agree(c, [0, 1, 2], 0);
  });

  it('전해 달라는 말로도 남의 번호를 쓸 수 없다', () => {
    const c = crowd(4, { blocked: [[1, 2]] });
    const relay = (from: number, who: number, body: object) => (c.parties[from] as unknown as { say(id: number, m: object): void }).say(0, { t: 'relay', who, body: JSON.stringify(body) });
    relay(1, 2, { t: 'finish', car: 3, time: 50 }); // 3의 기록이라고 우긴다
    relay(1, 2, { t: 'room', you: 2, state: { ...c.parties[0]!.state, seed: '가짜' } });
    relay(1, 2, { t: 'gone', who: 2, why: 'kicked' });
    relay(1, 2, { t: 'start', at: 1, round: 4, grid: [2] });
    c.run(300);
    expect(c.logs[2]).toMatchObject({ finishes: [], starts: [], closed: [] });
    agree(c, [0, 1, 2, 3], 0);
  });

  it('직접 이어진 손님이 방장의 말을 해도 받지 않는다', () => {
    const c = crowd(3);
    (c.parties[1] as unknown as { say(id: number, m: object): void }).say(2, { t: 'room', you: 2, state: { ...c.parties[0]!.state, seed: '가짜' } });
    c.run(300);
    agree(c, [0, 1, 2], 0);
  });

  for (const [rtt, loss] of [[20, 0], [80, 0.02], [150, 0.02]] as const) for (const racing of [false, true]) {
    it(`지연 ${rtt}ms, ${racing ? '레이스 중' : '방 화면'}: 방장이 나가거나 꺼지면 모두의 방이 끝난다`, () => {
      for (const sudden of [false, true]) {
        const c = crowd(4, { rtt, loss, blocked: [[1, 2]] });
        if (racing) {
          c.parties[0]!.set({ grid: [0, 1, 2, 3] });
          c.parties[0]!.start();
          c.run(1000);
        }
        if (sudden) c.dead.add(0);
        else c.parties[0]!.leave();
        c.run(sudden ? 6000 : 1000);
        for (const i of [1, 2, 3]) {
          expect(c.logs[i]!.closed).toEqual([sudden ? 'lost' : 'left']);
          expect(c.parties[i]!.host).toBe(false);
          expect(c.parties[i]!.others).toEqual([]);
        }
      }
    });
  }

  it('손님 하나만 떨어지면 그 사람만 나간다', () => {
    const c = crowd(4);
    for (const i of [0, 2, 3]) c.block(1, i);
    c.run(16000);
    agree(c, [0, 2, 3], 0);
    expect(c.logs[1]!.closed).toEqual(['lost']);
  });

  it('번호는 나간 사람의 것과 겹치지 않는다', () => {
    const c = crowd(3);
    c.parties[2]!.leave();
    c.run(500);
    c.enter(3);
    c.run(4000);
    agree(c, [0, 1, 3], 0);
  });

  it('추방하면 이유와 함께 나가고, 손님은 추방할 수 없다', async () => {
    const c = crowd(4, { blocked: [[1, 2]] });
    const who = await c.parties[0]!.kick(2);
    expect(who).toEqual({ name: '2', id: 'id2', ips: [] });
    c.run(500);
    await Promise.resolve();
    expect(c.logs[2]!.closed).toEqual(['kicked']);
    agree(c, [0, 1, 3], 0);
    expect(c.logs[3]!.gone).toEqual(['2 kicked']);
    expect(await c.parties[3]!.kick(1)).toBeNull(); // 손님은 추방할 수 없다
  });

  for (const [rtt, loss] of [[20, 0], [80, 0.02], [150, 0.02]] as const) it(`지연 ${rtt}ms: 동시에 통과해도 모두 같은 순위와 기록을 받는다`, () => {
    const c = crowd(4, { rtt, loss, blocked: [[2, 3]] });
    const grid = [3, 1, 0, 2];
    c.parties[0]!.set({ grid });
    c.parties[0]!.start();
    c.run(1000);
    c.parties.forEach((_, i) => { c.judges[i] = new Judge(grid, [0, 1, 2, 3], false, 30); });
    // 각자 자기 기록만 안다. 1과 2는 같은 시각, 3은 1000분의 1초 늦다
    for (const [car, time] of [[1, 70], [2, 70], [3, 70.001], [0, 70.0005]] as const) {
      c.judges[car]!.finish(car, time);
      c.parties[car]!.finish(car, time);
    }
    const who = [0, 1, 2, 3];
    for (let k = 0; k < 200; k++) {
      c.run(20);
      if (!c.logs[0]!.ends.length && c.judges[0]!.over(70.1 + k * 0.02)) c.parties[0]!.end(c.judges[0]!.rows(() => 0));
    }
    agree(c, who, 0);
    for (const i of who) {
      expect(c.logs[i]!.ends).toHaveLength(1);
      expect(c.logs[i]!.ends[0]!.map((x) => [x.car, x.time])).toEqual([[1, 70], [2, 70], [0, 70.0005], [3, 70.001]]);
    }
    expect(c.parties[0]!.state.racing).toBe(false);
  });
});

// ---- 추방
describe('IP 와 블랙리스트', () => {
  const line = (type: string, ip: string) => `a=candidate:1 1 udp 2122 ${ip} 5000 typ ${type} raddr 0.0.0.0`;
  const sdp = (...c: [string, string][]) => c.map(([t, ip]) => line(t, ip)).join('\r\n');
  it('IP 를 견줄 글자로 바꾼다. IPv6 는 앞 64비트만 본다', () => {
    expect(ipKey('203.0.113.5')).toBe('203.0.113.5');
    expect(ipKey('::ffff:203.0.113.5')).toBe('203.0.113.5');
    expect(ipKey('2001:DB8:1:2:3:4:5:6')).toBe(ipKey('2001:db8:1:2::9'));
    expect(ipKey('2001:db8:1:2::')).not.toBe(ipKey('2001:db8:1:3::'));
    for (const bad of ['', '1.2.3', '1.2.3.256', 'a.local', '1::2::3', '12345::', 'g::1', '1:2:3']) expect(ipKey(bad)).toBeNull();
  });
  it('집 안이나 통신사 안의 주소는 공인 IP 가 아니다', () => {
    expect(['8.8.8.8', '45.0.0.1', '2606:4700::1'].every(isPublic)).toBe(true);
    for (const ip of ['10.0.0.1', '192.168.0.2', '172.20.1.1', '100.64.3.3', '127.0.0.1', '169.254.1.1', 'fe80::1', 'fd00::1', '::1', 'x.local', '']) expect(isPublic(ip)).toBe(false);
  });
  it('중계 서버의 IP 는 상대의 것으로 보지 않는다', () => {
    const stats = [{ type: 'remote-candidate', candidateType: 'prflx', address: '45.0.0.1' }, { type: 'remote-candidate', candidateType: 'srflx', address: '45.0.0.12' }, { type: 'remote-candidate', candidateType: 'host', address: '' }];
    expect(addressesOf(sdp(['host', 'a.local'], ['srflx', '45.0.0.12'], ['relay', '45.0.0.1']), sdp(['srflx', '45.0.0.11'], ['relay', '45.0.0.1']), stats)).toEqual({ theirs: ['45.0.0.12'], mine: ['45.0.0.11'] });
    // 중계로만 이어졌으면 모르는 것이다
    expect(addressesOf(sdp(['relay', '45.0.0.1']), sdp(['srflx', '45.0.0.11']), [{ type: 'remote-candidate', candidateType: 'prflx', address: '45.0.0.7' }]).theirs).toEqual([]);
    expect(addressesOf(sdp(['srflx', '45.0.0.1']), sdp(['relay', '45.0.0.1'])).theirs).toEqual([]);
  });
  it('같은 공유기를 쓰면 ID 로만 막는다', () => {
    const s = new Shut();
    s.add('a', ['45.0.0.11']);
    expect(s.has('b', { theirs: ['45.0.0.11'], mine: ['45.0.0.20'] })).toBe(true);
    expect(s.has('b', { theirs: ['45.0.0.11'], mine: ['45.0.0.11'] })).toBe(false);
    expect(s.has('b', { theirs: ['45.0.0.11'], mine: [] })).toBe(false); // 견줄 수 없다
    expect(s.has('a', { theirs: [], mine: [] })).toBe(true);
  });
  it('목록은 저장되고, 더하고 지우고 메모할 수 있다. 저장된 것이 이상하면 버린다', () => {
    const data = new Map<string, string>();
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    const b = new Blacklist(store);
    b.add({ name: '철수', at: 1, id: 'z', ips: ['45.0.0.9'], memo: '' });
    expect([b.addIp('abc', 2), b.addIp(' 2606:4700:1:2::1 ', 2), b.addIp('2606:4700:1:2::7', 3)]).toEqual(['bad', 'ok', 'same']);
    b.setMemo(b.all[1]!, '  너무 세게 박음 ');
    const again = new Blacklist(store);
    expect(again.all.map((x) => [x.name, x.memo])).toEqual([['직접 추가', ''], ['철수', '너무 세게 박음']]);
    expect(again.has('q', { theirs: ['2606:4700:1:2:aaaa::'], mine: ['2606:4700:9::1'] })).toBe(true);
    again.remove(again.all[1]!);
    expect(b.has('z', { theirs: ['45.0.0.9'], mine: ['1.1.1.1'] })).toBe(false);
    for (const [k] of data) data.set(k, '[{"name":1},null,{"name":"a","at":1,"id":null,"ips":["x"],"memo":""}]');
    expect(new Blacklist(store).all).toEqual([{ name: 'a', at: 1, id: null, ips: [], memo: '' }]);
  });
  it('막힌 사람은 비밀번호를 묻기 전에 거절하고 이유를 말하지 않는다', async () => {
    for (const late of [false, true]) {
      const inside: string[] = [];
      let asked = 0;
      const at: Addresses = { theirs: ['45.0.0.9'], mine: ['45.0.0.1'] };
      const shut = new Shut();
      shut.add(null, ['45.0.0.9']);
      const door = new Door({ full: () => true, admit: (_, w) => inside.push(w.name), version: '1', banned: (w, a) => shut.has(w.id, a) }, () => 0);
      door.password = 'x';
      door.locked = true;
      const [host, guest] = new Wire(0).ends;
      // IP 가 조금 늦게 읽힐 수도 있다
      host.addresses = () => Promise.resolve(late && asked++ === 0 ? { theirs: [], mine: [] } : at);
      const sent: string[] = [];
      host.send = (t) => sent.push(t);
      void guest;
      door.knock(host);
      host.onText(JSON.stringify({ t: 'hello', v: '1', name: '철수', id: 'q' }));
      await new Promise((r) => setTimeout(r, 400));
      expect(sent).toEqual(['{"t":"banned"}']);
      expect(inside).toEqual([]);
    }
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
      // AI 는 부딪히는 순간에도 운전하고 있어서, 말이 도착하는 때에 따라 2.7~4.7 사이로 달라진다
      expect(best.pushed).toBeGreaterThan(target ? 2 : 3);
      expect(best.pushed).toBeLessThan(16);
      expect(off.at(-1)!).toBeLessThan(2.5);
    });
  }

  /** 사람 n 명과 AI 가 각자의 컴퓨터에서 달린다. 1번과 2번은 직접 이어지지 않는다 */
  const together = (n: number, ais: number, rtt: number, loss: number, seconds: number, full = false) => {
    const c = crowd(n, { rtt, loss, blocked: [[1, 2]] });
    const who = Array.from({ length: n }, (_, i) => i);
    const grid = [...who, ...Array.from({ length: ais }, (_, i) => AI_ID + i)];
    c.parties[0]!.set({ grid });
    c.parties[0]!.start();
    const at = c.parties[0]!.shared() + 3600;
    c.run(3600 - 1000);
    const races = c.parties.map((p) => new Race(course, false, grid.indexOf(p.me), 60));
    const cars = races.map((x) => ({ ...createCar(x.slot.x, x.slot.z, x.slot.heading), y: ground.height(x.slot.x, x.slot.z) }));
    c.parties.forEach((p, i) => { c.fields[i] = new PartyField(races[i]!, ground, tuning, { grid, me: p.me, host: i === 0, level: 'easy', seed, crash: true, name: String, tell: (peer, h) => p.hit(peer, h) }); });
    races.forEach((x) => x.begin(x.slot));
    const track = trackOf(course);
    const drivers = cars.map((car, i) => new Driver(50 + i, 0, 'normal', track, tuning, track.aside(0, car.x, car.z)));
    const keys: CarInput[] = cars.map(() => ({ throttle: 0, brake: 0, steer: 0, handbrake: true }));
    const off = { near: [] as number[], far: [] as number[], relayed: [] as number[] };
    /** 사람마다 한 화면을 계산하는 데 걸린 시간(ms)의 합과, 보낸 묶음의 수와 크기 */
    const cost = who.map(() => 0);
    const sent = who.map(() => ({ n: 0, bytes: 0 }));
    for (let f = 0; f < seconds * 60; f++) {
      c.run(1000 / 60);
      for (const i of who) {
        const [p, x, field, car] = [c.parties[i]!, races[i]!, c.fields[i]!, cars[i]!];
        const since = (p.shared() - at) / 1000;
        for (let k = 0; k < 2; k++) {
          if (k === 0 && f % 2 === 0 && x.phase === 'racing') keys[i] = drivers[i]!.think(DT * 4, car, track.see(x.me.dist, car), field.near(x.me.dist), x.me);
          const held = x.control(keys[i]!, car);
          stepCar(car, held, tuning, DT, ground);
          x.step(DT, car, held);
          const t = performance.now();
          field.step(DT, car);
          cost[i]! += performance.now() - t;
        }
        if (x.phase === 'countdown') x.left = Math.max(1e-6, -since);
        else x.time = Math.max(0, since);
        const t = performance.now();
        field.sync(p.shared());
        cost[i]! += performance.now() - t;
        const withAi = i === 0 && f % 3 === 0;
        const now = f * 1000 / 60;
        for (const id of p.others) if (field.due(id, now, car, withAi || full)) {
          const packet = field.packet(id, p.shared(), car, x.control(keys[i]!, car), withAi);
          sent[i]!.n++;
          sent[i]!.bytes += 16 + 68 * packet.cars.length + 93; // 93 은 인터넷으로 보낼 때 붙는 것
          p.cast(id, packet);
        }
      }
      if ((c.parties[1]!.shared() - at) / 1000 < 1) continue;
      for (const i of who) for (const j of who) {
        const seen = i === j ? null : c.fields[i]!.byId(j);
        if (!seen) continue;
        const gap = Math.hypot(cars[i]!.x - cars[j]!.x, cars[i]!.z - cars[j]!.z);
        off[i + j === 3 && i * j === 2 ? 'relayed' : gap < 40 ? 'near' : 'far'].push(Math.hypot(seen.car.x - cars[j]!.x, seen.car.z - cars[j]!.z));
      }
    }
    const at95 = (v: number[]) => (v.length ? v.sort((a, b) => a - b)[Math.floor(v.length * 0.95)]! : 0);
    const r = { near: at95(off.near), far: at95(off.far), relayed: at95(off.relayed) };
    const rate = (i: number) => `${Math.round(sent[i]!.n / seconds)}번 ${Math.round(sent[i]!.bytes * 8 / 1000 / seconds)}kbps`;
    const each = (i: number) => (cost[i]! / seconds / 60).toFixed(2);
    console.log(`${n}명 AI ${ais} ${rtt}ms${full ? ' (모두에게 자주)' : ''}: 어긋남 95% 가까이 ${r.near.toFixed(2)} 멀리 ${r.far.toFixed(2)} 전달 ${r.relayed.toFixed(2)} m, 초당 방장 ${rate(0)}, 손님 ${rate(n - 1)}, 화면마다 방장 ${each(0)}ms 손님 ${each(n - 1)}ms`);
    return { c, races, who, off: r };
  };

  for (const [n, ais, rtt, loss] of [[4, 2, 20, 0], [4, 2, 80, 0.02], [4, 2, 150, 0.02], [8, 4, 20, 0], [8, 4, 80, 0.02], [8, 4, 150, 0.02], [12, 0, 20, 0], [12, 0, 80, 0.02], [12, 0, 150, 0.02]] as const) {
    it(`지연 ${rtt}ms, 손실 ${loss * 100}%: ${n}명과 AI ${ais}대가 한 쌍이 막힌 채로 달린다`, () => {
      const { c, races, who, off } = together(n, ais, rtt, loss, 22);
      expect(off.near).toBeLessThan(3);
      expect(off.far).toBeLessThan(5);
      expect(off.relayed).toBeLessThan(5);
      expect(races[1]!.me.dist).toBeGreaterThan(400);
      agree(c, who, 0);
    });
  }
  it('방장이 자리를 비운 동안의 AI 는 나중에 몰아서 계산해도 계속 계산한 것과 똑같이 달린다', () => {
    const grid = [0, 1, AI_ID, AI_ID + 1, AI_ID + 2];
    const run = (gaps: (t: number) => number) => {
      const x = new Race(course, false, 0, 60);
      const car = { ...createCar(x.slot.x, x.slot.z, x.slot.heading), y: ground.height(x.slot.x, x.slot.z), vz: 20 };
      const field = new PartyField(x, ground, tuning, { grid, me: 0, host: true, level: 'normal', seed, crash: true, name: String, tell: () => {} });
      x.begin(x.slot);
      x.phase = 'racing';
      field.away = true;
      const at = { ...car };
      for (let t = 0; t < 20;) { t += gaps(t); field.catchUp(Math.min(t, 20) + 1e-6, car); }
      expect(car).toEqual(at); // 내 차는 아무 일도 겪지 않는다
      const mine = field.packet(1, 0, car, { throttle: 1, brake: 0, steer: 0, handbrake: false }, true).cars[0]!;
      expect(mine).toMatchObject({ ghost: true, keys: { throttle: 0, handbrake: true }, car: { vx: 0, vz: 0 } });
      return grid.slice(2).map((id) => field.byId(id)!.racer.dist);
    };
    const steady = run(() => 0.05);
    const rough = run((t) => (t < 5 ? 0.05 : 4.5));
    expect(Math.min(...steady)).toBeGreaterThan(300);
    rough.forEach((d, i) => expect(d).toBeCloseTo(steady[i]!, 6));
  });

  it('출발선에 가만히 선 사람 바로 뒤의 AI 도 비켜서 간다', () => {
    const grid = [0, 1, AI_ID, AI_ID + 1, AI_ID + 2];
    const x = new Race(course, false, 0, 60);
    const car = { ...createCar(x.slot.x, x.slot.z, x.slot.heading), y: ground.height(x.slot.x, x.slot.z) };
    const field = new PartyField(x, ground, tuning, { grid, me: 0, host: true, level: 'normal', seed, crash: true, name: String, tell: () => {} });
    x.begin(x.slot);
    x.phase = 'racing';
    const keys = { throttle: 0, brake: 0, steer: 0, handbrake: true };
    for (let t = 0; t < 20 * 120; t++) {
      x.time += DT;
      if (t % 4 === 0) {
        field.receive(1, { round: 1, seen: 0, time: x.time * 1000, cars: [{ id: 1, car: { ...field.byId(1)!.car }, keys, jump: 0, ghost: false, hitAt: -1 }] });
        field.sync(x.time * 1000);
      }
      field.step(DT, car);
    }
    for (const id of grid.slice(2)) expect(field.byId(id)!.racer.dist).toBeGreaterThan(300);
  });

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
