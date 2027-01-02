import type { Rules } from '../modes/rules';
import type { Addresses } from './address';
import { bannable } from './bans';
import type { Dial, Dialer } from './dial';
import type { End, Guest, Link } from './door';
import { AI_ID, packCars, readCars, readParty, unwrapCars, wrapCars, type Gone, type Knock, type Member, type Packet, type PartyMsg, type RoomState, type Row, type Start } from './partyWire';
import { Pulse } from './pulse';
import { LEAD } from './session';

/** 방에 들어올 수 있는 사람의 수. 5단계에서 12명으로 늘린다 */
export const MAX_PEOPLE = 4;
const HOST = 0;
const QUIET = 2500; // 직접 이은 길에서 이만큼 소식이 없으면 방장에게 전해 달라고 한다 (ms)
const REDIAL = 10000;
const DIALS = 4; // 직접 잇기를 해 보는 횟수

export interface PartyEvents {
  /** 방의 상태가 바뀌었다. was 는 바로 전의 상태이고, 손님이 막 들어왔으면 null */
  onState(now: RoomState, was: RoomState | null): void;
  onGone(who: Member, why: Gone): void;
  onStart(s: Start): void;
  onHit(peer: number, h: Knock): void;
  onPacket(peer: number, p: Packet): void;
  onFinish(car: number, time: number): void;
  onLate(car: number, at: number): void;
  onGiveUp(car: number): void;
  onEnd(rows: Row[]): void;
  /** 방에서 떨어졌다. 방장이 나가거나 끊기면 방은 끝난다 */
  onClosed(why: End | 'kicked'): void;
}
export interface PartyOptions {
  now?: () => number;
  /** 방 안의 사람끼리 직접 잇는 방법. 없으면 모두 방장이 전한다 */
  dial?: Dialer;
}

interface Peer {
  /** 직접 이은 선. 없으면 방장이 전한다 */
  link: Link | null;
  pulse: Pulse;
  slow: boolean;
  /** 직접 이은 길로 마지막 소식을 들은 시각 */
  heard: number;
  dial: Dial | null;
  /** 지금 잇는 시도의 번호와, 지금까지 해 본 횟수, 다음에 해 볼 시각 */
  n: number;
  tries: number;
  next: number;
  /** 그 브라우저의 무작위 ID. 방장만 안다 */
  id: string | null;
}

/**
 * 한 방에 모인 사람들. 방장은 상태를 정해 모두에게 보내고, 손님은 받아서 따른다. 사람끼리는 서로 직접 잇고, 안 되는 쌍만 방장이 전한다.
 * 누가 보낸 말인지는 연결로 알기 때문에, 남의 번호를 적은 말은 버린다. 화면과 무관해서 그대로 테스트한다.
 */
export class Party {
  me = 0;
  state: RoomState;
  private readonly peers = new Map<number, Peer>();
  /** 다음에 들어올 사람의 번호 */
  private next = 1;
  private round = 0;
  private racing = false;
  private closed = false;
  private entered: boolean;
  private readonly now: () => number;

  constructor(
    host: boolean, first: Omit<RoomState, 'members' | 'rev' | 'racing'> & { name: string },
    private readonly on: PartyEvents, private readonly o: PartyOptions = {},
  ) {
    this.now = o.now ?? (() => performance.now());
    const { name, ...rest } = first;
    this.state = { ...rest, members: [{ id: 0, name, ready: true, away: false }], rev: 0, racing: false };
    this.entered = host;
  }

  get host(): boolean {
    return this.entered && this.me === HOST;
  }

  // ---- 연결
  /** 방장: 문을 지나온 손님을 맞는다 */
  admit(link: Link, guest: Guest): void {
    const { members, grid } = this.state;
    // 번호가 AI 의 것까지 가면 비어 있는 번호부터 다시 쓴다
    let id = this.next;
    if (id >= AI_ID) for (id = 1; members.some((m) => m.id === id) || grid.includes(id);) id++;
    this.next = id + 1;
    this.meet(id).id = guest.id;
    this.attach(id, link);
    this.change({ members: [...members, { id, name: guest.name, ready: false, away: false }] });
  }
  /** 손님: 방장과 이어졌다 */
  join(link: Link): void {
    this.meet(HOST);
    this.attach(HOST, link);
  }

  private meet(id: number): Peer {
    let p = this.peers.get(id);
    if (!p) {
      const say = (m: PartyMsg) => this.say(id, m);
      p = { link: null, pulse: new Pulse(say, id === HOST, this.now), slow: false, heard: 0, dial: null, n: 0, tries: 0, next: 0, id: null };
      p.pulse.racing = this.racing;
      this.peers.set(id, p);
    }
    return p;
  }

  private attach(id: number, link: Link): void {
    const p = this.peers.get(id)!;
    p.link = link;
    p.heard = this.now();
    link.onClose = () => {
      if (p.link !== link) return;
      p.link = null;
      this.unlinked(id);
    };
    link.onText = (text) => {
      if (this.peers.get(id) !== p) return;
      p.heard = this.now();
      const m = readParty(text);
      if (!m) return;
      if (m.t === 'relay') this.pass(id, m.who, m.body);
      else this.hear(id, m);
    };
    link.onFast = (data) => {
      if (this.peers.get(id) !== p) return;
      p.heard = this.now();
      const w = unwrapCars(data);
      if (!w) return this.cars(id, data);
      if (this.host) {
        if (w.who !== id && w.who !== this.me) this.peers.get(w.who)?.link?.fast(wrapCars(id, w.body));
      } else if (id === HOST && w.who !== id && !this.peers.get(w.who)?.link) this.cars(w.who, w.body);
    };
  }
  /** 전해 달라는 말과 전해 온 말. 방장만 전할 수 있다 */
  private pass(from: number, who: number, body: string): void {
    if (this.host) {
      if (who !== from && who !== this.me) this.peers.get(who)?.link?.send(JSON.stringify({ t: 'relay', who: from, body } satisfies PartyMsg));
      return;
    }
    if (from !== HOST || who === from || !this.peers.has(who)) return;
    const m = readParty(body);
    if (m && m.t !== 'relay') this.hear(who, m);
  }

  private hear(id: number, m: PartyMsg): void {
    const p = this.peers.get(id);
    if (!p || this.closed) return;
    p.pulse.heard();
    if (!p.pulse.take(m)) this.take(id, p, m);
  }
  private cars(id: number, data: unknown): void {
    const p = readCars(data);
    if (!p || !this.racing || p.round !== (this.round & 255)) return;
    this.peers.get(id)?.pulse.heard();
    // 사람은 자기 차만, AI 를 맡은 사람은 AI 까지 보낼 수 있다
    if (p.cars.every((c) => this.owns(id, c.id))) this.on.onPacket(id, p);
  }
  private owns(peer: number, car: number): boolean {
    return car === peer || (peer === HOST && car >= AI_ID);
  }

  private say(id: number, m: PartyMsg): void {
    const p = this.peers.get(id);
    if (!p) return;
    const text = JSON.stringify(m);
    if (p.link) p.link.send(text);
    else if (!this.host && id !== HOST) this.peers.get(HOST)?.link?.send(JSON.stringify({ t: 'relay', who: id, body: text } satisfies PartyMsg));
  }
  private tell(m: PartyMsg): void {
    for (const id of this.peers.keys()) this.say(id, m);
  }

  /** 직접 이은 길이 끊겼다 */
  private unlinked(id: number): void {
    if (this.closed) return;
    if (this.host) this.drop(id, 'lost');
    else if (id === HOST) this.close('lost');
    else {
      const p = this.peers.get(id);
      if (p) p.next = this.now() + 1000;
    }
  }

  /** 방의 사람들과 연결을 맞춘다 */
  private match(): void {
    const ids = this.state.members.map((m) => m.id);
    for (const id of ids) if (id !== this.me) this.meet(id);
    for (const id of [...this.peers.keys()]) if (!ids.includes(id)) this.forget(id);
    this.reach();
  }
  private forget(id: number): void {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    p.dial?.close();
    p.link?.close();
  }
  /** 아직 직접 이어지지 않은 손님에게 연결을 건다. 늦게 들어온 쪽이 건다 */
  private reach(): void {
    if (!this.o.dial || this.host) return;
    for (const [id, p] of this.peers) {
      if (id === HOST || id > this.me || p.link || p.dial || p.tries >= DIALS || this.now() < p.next) continue;
      this.call(id, p, true, p.n + 1);
    }
  }
  private call(id: number, p: Peer, offer: boolean, n: number): void {
    p.n = n;
    p.tries++;
    const dial: Dial = this.o.dial!(offer, (data) => { if (p.n === n) this.say(id, { t: 'signal', n, data }); }, (link) => {
      if (p.dial !== dial && p.dial !== null) return link?.close();
      p.dial = null;
      p.next = this.now() + REDIAL;
      if (!link) return;
      if (this.closed || this.peers.get(id) !== p || p.n !== n) return link.close();
      this.attach(id, link);
    });
    p.dial = dial;
  }
  private signal(id: number, p: Peer, n: number, data: string): void {
    if (!this.o.dial) return;
    // 늦게 들어온 쪽이 새로 걸어 왔다
    if (id > this.me && n > p.n) {
      const old = p.dial;
      p.dial = null;
      p.n = n;
      old?.close();
      const { link } = p;
      p.link = null;
      link?.close();
      this.call(id, p, false, n);
    }
    if (n === p.n) p.dial?.hear(data);
  }

  private take(id: number, peer: Peer, m: PartyMsg): void {
    const fromHost = id === HOST;
    switch (m.t) {
      case 'bye':
        if (this.host) this.drop(id, 'left');
        else if (fromHost) this.close('left');
        return;
      case 'signal': return this.signal(id, peer, m.n, m.data);
      case 'slow': peer.slow = true; return;
      case 'hit': if (this.owns(id, m.from)) this.on.onHit(id, m); return;
      case 'finish': if (this.owns(id, m.car)) this.on.onFinish(m.car, m.time); return;
      case 'late': return this.on.onLate(id, m.at);
      case 'giveup': return this.on.onGiveUp(id);
    }
    if (this.host) {
      const who = this.state.members.find((x) => x.id === id);
      if (!who) return;
      // 옵션이 바뀌기 전에 누른 준비는 받지 않는다
      if (m.t === 'ready' && (!m.on || m.rev === this.state.rev)) this.mark(id, { ready: m.on });
      else if (m.t === 'away') this.mark(id, { away: m.on });
      return;
    }
    // 여기부터는 방장만 할 수 있는 말
    if (!fromHost) return;
    if (m.t === 'room') { if (m.you !== HOST) this.update(m.you, m.state); }
    else if (m.t === 'end') this.on.onEnd(m.rows);
    else if (m.t === 'start') this.go(m);
    else if (m.t === 'gone') {
      if (m.who === this.me) return this.close(m.why === 'kicked' ? 'kicked' : 'lost');
      const who = this.state.members.find((x) => x.id === m.who);
      if (!who) return;
      this.forget(m.who);
      this.state = { ...this.state, members: this.state.members.filter((x) => x !== who) };
      this.on.onGone(who, m.why);
    }
  }

  /** 방장이 보낸 상태 */
  private update(you: number, state: RoomState): void {
    const was = this.entered ? this.state : null;
    this.entered = true;
    this.me = you;
    this.state = state;
    this.match();
    this.on.onState(state, was);
  }

  // ---- 나가기
  /** 방장: 그 사람을 방에서 뺀다 */
  private drop(id: number, why: Gone): void {
    const who = this.state.members.find((x) => x.id === id);
    if (!who || this.closed) return;
    // 내 연결이 끊긴 것을 그 사람이 나중에라도 알 수 있게 한다
    if (why === 'lost') this.say(id, { t: 'gone', who: id, why });
    this.forget(id);
    this.tell({ t: 'gone', who: id, why });
    this.on.onGone(who, why);
    this.change({ members: this.state.members.filter((x) => x.id !== id) });
  }
  /** 방장: 추방한다. 막는 것은 블랙리스트가 하니, 거기에 적을 것을 돌려준다 */
  async kick(id: number): Promise<{ name: string; id: string | null; ips: string[] } | null> {
    const who = this.state.members.find((x) => x.id === id);
    if (!this.host || !who || id === this.me) return null;
    const p = this.peers.get(id)!;
    const ips = bannable(await this.look(p));
    if (this.host && this.peers.get(id) === p) {
      this.say(id, { t: 'gone', who: id, why: 'kicked' });
      this.drop(id, 'kicked');
    }
    return { name: who.name, id: p.id, ips };
  }
  private look(p: Peer): Promise<Addresses> {
    const none = { theirs: [], mine: [] };
    return p.link?.addresses?.().catch(() => none) ?? Promise.resolve(none);
  }
  leave(): void {
    if (this.closed) return;
    this.closed = true;
    this.tell({ t: 'bye' });
    this.cut();
  }
  private cut(): void {
    for (const p of this.peers.values()) {
      p.dial?.close();
      p.link?.close();
    }
    this.peers.clear();
  }
  private close(why: End | 'kicked'): void {
    if (this.closed) return;
    this.closed = true;
    this.cut();
    this.on.onClosed(why);
  }

  /** 1초에 네 번쯤 부른다 */
  tick(): void {
    if (this.closed) return;
    const now = this.now();
    for (const [id, p] of [...this.peers]) {
      if (this.peers.get(id) !== p) continue;
      const alive = p.pulse.tick();
      if (!alive && this.host) this.drop(id, 'lost');
      else if (!alive && id === HOST) this.close('lost');
      else if (p.pulse.lagging() && !p.slow) {
        p.slow = true;
        this.say(id, { t: 'slow' });
      }
      // 직접 이은 길만 막혔으면 방장을 거친다
      if (!this.host && id !== HOST && p.link && now - p.heard > QUIET) {
        const { link } = p;
        p.link = null;
        p.next = now + REDIAL;
        link.close();
      }
      if (this.closed) return;
    }
    this.reach();
  }

  /** 모두가 같이 쓰는 시각 (ms). 방장의 시계다 */
  shared(t = this.now()): number {
    return this.peers.get(HOST)?.pulse.shared(t) ?? t;
  }
  /** 그 사람과의 연결이 느려서 이번 판의 충돌을 껐는지 */
  slow(id: number): boolean {
    return this.peers.get(id)?.slow ?? false;
  }
  /** 그 사람의 소식이 끊긴 지 얼마나 됐는지 (ms) */
  silence(id: number): number {
    return this.peers.get(id)?.pulse.silence ?? 0;
  }
  rtt(id: number): number {
    return this.peers.get(id)?.pulse.rtt ?? 0;
  }
  /** 직접 이어졌는지. 아니면 방장이 전한다 */
  direct(id: number): boolean {
    return !!this.peers.get(id)?.link;
  }
  get others(): number[] {
    return [...this.peers.keys()];
  }
  // ---- 방장이 정하는 것
  /** 방의 상태를 바꾼다. 레이스에 영향을 주는 것이 바뀌었으면 모두 다시 준비한다 */
  set(next: Partial<Omit<RoomState, 'members' | 'rev'>>): void {
    const { state } = this;
    const key = (s: { rules: Rules; seed: string; finish: number | null }) => JSON.stringify([s.rules, s.seed, s.finish]);
    const again = key({ ...state, ...next }) !== key(state);
    this.change({
      ...next,
      ...(again && { rev: state.rev + 1, members: this.unready() }),
    });
  }
  private unready(): Member[] {
    return this.state.members.map((m) => ({ ...m, ready: m.id === HOST }));
  }
  private mark(id: number, what: Partial<Member>): void {
    this.change({ members: this.state.members.map((m) => (m.id === id ? { ...m, ...what } : m)) });
  }
  private change(next: Partial<RoomState>): void {
    const was = this.state;
    const now: RoomState = { ...was, ...next };
    if (JSON.stringify(now) === JSON.stringify(was)) return;
    this.state = now;
    this.on.onState(now, was);
    // 알리는 사이에 또 바뀌었으면 그쪽에서 이미 보냈다
    if (this.state === now) this.spread();
  }
  private spread(): void {
    for (const id of this.peers.keys()) this.say(id, { t: 'room', you: id, state: this.state });
  }

  /** 지금까지 달린 판의 수 */
  get played(): number {
    return this.round;
  }

  /** 모두 준비했는지. 방장은 시작을 누르는 것이 준비다 */
  get ready(): boolean {
    return this.state.members.every((m) => m.ready);
  }

  start(): void {
    const s: Start = { at: this.shared() + LEAD, round: this.round + 1, grid: this.state.grid };
    this.tell({ t: 'start', ...s });
    this.go(s);
    this.change({ racing: true, members: this.unready() });
  }
  private go(s: Start): void {
    this.round = s.round;
    // 늦게 들어와 이번 판에 자리가 없는 사람은 방에서 기다린다
    if (!s.grid.includes(this.me)) return;
    this.race(true);
    this.on.onStart(s);
  }
  private race(on: boolean): void {
    this.racing = on;
    for (const p of this.peers.values()) {
      p.pulse.racing = on;
      p.slow = false;
      if (!on) p.tries = 0;
    }
  }

  /** 순위를 정해서 모두에게 알린다 */
  end(rows: Row[]): void {
    this.tell({ t: 'end', rows });
    this.on.onEnd(rows);
    this.change({ racing: false });
  }

  // ---- 손님과 방장이 모두 하는 것
  /** 방 화면으로 돌아왔다. 이번 판의 소식은 더 받지 않는다 */
  rest(): void {
    this.race(false);
  }
  setReady(on: boolean): void {
    this.say(HOST, { t: 'ready', on, rev: this.state.rev });
  }
  setAway(on: boolean): void {
    if (this.host) this.mark(this.me, { away: on });
    else this.say(HOST, { t: 'away', on });
  }
  finish(car: number, time: number): void { this.tell({ t: 'finish', car, time }); }
  late(at: number): void { this.tell({ t: 'late', at }); }
  giveUp(): void { this.tell({ t: 'giveup' }); }
  hit(peer: number, h: Omit<Knock, 't'>): void { this.say(peer, { t: 'hit', ...h }); }
  cast(peer: number, p: Omit<Packet, 'round'>): void {
    const data = packCars({ ...p, round: this.round });
    const { link } = this.peers.get(peer) ?? {};
    if (link) link.fast(data);
    else if (!this.host) this.peers.get(HOST)?.link?.fast(wrapCars(peer, data));
  }
}
