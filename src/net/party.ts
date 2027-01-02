import type { Rules } from '../modes/rules';
import type { End, Guest, Link } from './door';
import { AI_ID, packCars, readCars, readParty, type Knock, type Member, type Packet, type PartyMsg, type RoomState, type Row, type Start } from './partyWire';
import { Pulse } from './pulse';
import { LEAD } from './session';

/** 방에 들어올 수 있는 사람의 수. 3단계에서 4명, 5단계에서 12명으로 늘린다 */
export const MAX_PEOPLE = 2;

export interface PartyEvents {
  /** 방의 상태가 바뀌었다. was 는 바로 전의 상태이고, 손님이 막 들어왔으면 null */
  onState(now: RoomState, was: RoomState | null): void;
  onGone(who: Member, why: 'left' | 'lost'): void;
  onStart(s: Start): void;
  onHit(peer: number, h: Knock): void;
  onPacket(peer: number, p: Packet): void;
  onFinish(car: number, time: number): void;
  onLate(car: number, at: number): void;
  onGiveUp(car: number): void;
  onEnd(rows: Row[]): void;
  /** 손님이 방에서 떨어졌다 */
  onClosed(why: End): void;
}

interface Peer { link: Link; pulse: Pulse; slow: boolean }

/**
 * 한 방에 모인 사람들. 방장은 상태를 정해 모두에게 보내고, 손님은 받아서 따른다.
 * 누가 보낸 말인지는 연결로 알기 때문에, 남의 번호를 적은 말은 버린다. 화면과 무관해서 그대로 테스트한다.
 */
export class Party {
  me = 0;
  state: RoomState;
  /** 사람 번호마다의 연결. 손님은 지금 방장 하나뿐이다 */
  private readonly peers = new Map<number, Peer>();
  private nextId = 1;
  private round = 0;
  private racing = false;
  private closed = false;
  private entered: boolean;

  constructor(
    readonly host: boolean, first: Omit<RoomState, 'members' | 'rev' | 'racing'> & { name: string },
    private readonly on: PartyEvents, private readonly now: () => number = () => performance.now(),
  ) {
    const { name, ...rest } = first;
    this.state = { ...rest, members: [{ id: 0, name, ready: true, away: false }], rev: 0, racing: false };
    this.entered = host;
  }

  // ---- 연결
  /** 방장: 문을 지나온 손님을 맞는다 */
  admit(link: Link, guest: Guest): void {
    const id = this.nextId++;
    this.wire(id, link, false);
    this.change({ members: [...this.state.members, { id, name: guest.name, ready: false, away: false }] });
  }
  /** 손님: 방장과 이어졌다 */
  join(link: Link): void {
    this.wire(0, link, true);
  }

  private wire(id: number, link: Link, follow: boolean): void {
    const say = (m: PartyMsg) => link.send(JSON.stringify(m));
    const peer: Peer = { link, pulse: new Pulse(say, follow, this.now), slow: false };
    this.peers.set(id, peer);
    link.onClose = () => this.drop(id, 'lost');
    link.onText = (text) => {
      const m = readParty(text);
      if (!m || this.peers.get(id) !== peer) return;
      peer.pulse.heard();
      if (!peer.pulse.take(m)) this.take(id, peer, m);
    };
    link.onFast = (data) => {
      const p = readCars(data);
      if (!p || this.peers.get(id) !== peer || !this.racing || p.round !== (this.round & 255)) return;
      peer.pulse.heard();
      // 사람은 자기 차만, 방장은 AI 까지 보낼 수 있다
      if (p.cars.every((c) => this.owns(id, c.id))) this.on.onPacket(id, p);
    };
  }
  private owns(peer: number, car: number): boolean {
    return car === peer || (peer === 0 && !this.host && car >= AI_ID);
  }

  private say(id: number, m: PartyMsg): void {
    this.peers.get(id)?.link.send(JSON.stringify(m));
  }
  private tell(m: PartyMsg): void {
    for (const id of this.peers.keys()) this.say(id, m);
  }

  private take(id: number, peer: Peer, m: PartyMsg): void {
    switch (m.t) {
      case 'bye': return this.drop(id, 'left');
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
    switch (m.t) {
      case 'room': {
        const was = this.entered ? this.state : null;
        this.entered = true;
        this.me = m.you;
        this.state = m.state;
        return this.on.onState(m.state, was);
      }
      case 'gone': {
        const who = this.state.members.find((x) => x.id === m.who);
        if (who) this.on.onGone(who, m.why);
        return;
      }
      case 'start': return this.go(m);
      case 'end': return this.on.onEnd(m.rows);
    }
  }

  private drop(id: number, why: 'left' | 'lost'): void {
    const peer = this.peers.get(id);
    if (!peer || this.closed) return;
    this.peers.delete(id);
    peer.link.close();
    if (!this.host) {
      this.closed = true;
      return this.on.onClosed(why);
    }
    const who = this.state.members.find((x) => x.id === id)!;
    this.tell({ t: 'gone', who: id, why });
    this.on.onGone(who, why);
    this.change({ members: this.state.members.filter((x) => x !== who) });
  }

  /** 내가 나간다 */
  leave(): void {
    if (this.closed) return;
    this.closed = true;
    this.tell({ t: 'bye' });
    for (const { link } of this.peers.values()) link.close();
    this.peers.clear();
  }

  /** 1초에 네 번쯤 부른다 */
  tick(): void {
    for (const [id, peer] of [...this.peers]) {
      if (!peer.pulse.tick()) this.drop(id, 'lost');
      else if (peer.pulse.lagging() && !peer.slow) {
        peer.slow = true;
        this.say(id, { t: 'slow' });
      }
    }
  }

  /** 모두가 같이 쓰는 시각 (ms). 방장의 시계가 기준이다 */
  shared(t = this.now()): number {
    return this.host ? t : this.peers.get(0)?.pulse.shared(t) ?? t;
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
      ...(again && { rev: state.rev + 1, members: state.members.map((m) => ({ ...m, ready: m.id === 0 })) }),
    });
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
    if (this.state === now) for (const id of this.peers.keys()) this.say(id, { t: 'room', you: id, state: now });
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
    this.change({ racing: true, members: this.state.members.map((m) => ({ ...m, ready: m.id === 0 })) });
  }
  private go(s: Start): void {
    // 늦게 들어와 이번 판에 자리가 없는 사람은 방에서 기다린다
    if (!s.grid.includes(this.me)) return;
    this.round = s.round;
    this.race(true);
    this.on.onStart(s);
  }
  private race(on: boolean): void {
    this.racing = on;
    for (const p of this.peers.values()) {
      p.pulse.racing = on;
      p.slow = false;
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
    this.say(0, { t: 'ready', on, rev: this.state.rev });
  }
  setAway(on: boolean): void {
    if (this.host) this.mark(0, { away: on });
    else this.say(0, { t: 'away', on });
  }
  finish(car: number, time: number): void { this.tell({ t: 'finish', car, time }); }
  late(at: number): void { this.tell({ t: 'late', at }); }
  giveUp(): void { this.tell({ t: 'giveup' }); }
  hit(peer: number, h: Omit<Knock, 't'>): void { this.say(peer, { t: 'hit', ...h }); }
  cast(peer: number, p: Omit<Packet, 'round'>): void {
    this.peers.get(peer)?.link.fast(packCars({ ...p, round: this.round }));
  }
}
