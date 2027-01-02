import type { Rules } from '../modes/rules';
import type { Addresses } from './address';
import { Shut, bannable } from './bans';
import type { Dial, Dialer } from './dial';
import type { End, Guest, Link } from './door';
import { AI_ID, packCars, readCars, readParty, unwrapCars, wrapCars, type Gone, type Knock, type Member, type Packet, type PartyMsg, type RoomState, type Row, type Start } from './partyWire';
import { Pulse } from './pulse';
import { LEAD } from './session';

/** 방에 들어올 수 있는 사람의 수. 5단계에서 12명으로 늘린다 */
export const MAX_PEOPLE = 4;
const QUIET = 2500; // 직접 이은 길에서 이만큼 소식이 없으면 방장에게 전해 달라고 한다 (ms)
const AUDIBLE = 3000; // 방장이 없어졌을 때, 이 안에 소식이 있던 사람끼리 방을 잇는다
const SETTLE = 8000; // 새 방장을 이만큼 기다려도 정해지지 않으면 방에서 나온다
const DOUBT = 2500; // 남은 사람이 모자라 보여도 이만큼은 표를 더 기다린다
const REDIAL = 10000;
const DIALS = 4; // 직접 잇기를 해 보는 횟수
const FROZE = 1500; // tick 이 이보다 늦게 불리면 내 컴퓨터가 멈췄던 것이다
const TOGETHER = 7000; // 이 안에 잇달아 끊긴 사람들은 한꺼번에 끊긴 것으로 본다

export interface PartyEvents {
  /** 방의 상태가 바뀌었다. was 는 바로 전의 상태이고, 손님이 막 들어왔으면 null */
  onState(now: RoomState, was: RoomState | null): void;
  onGone(who: Member, why: Gone): void;
  /** 내가 방장이 됐다. password 는 전 방장에게 받은 비밀번호이고, 받지 못했으면 null */
  onHost(password: string | null): void;
  onStart(s: Start): void;
  onHit(peer: number, h: Knock): void;
  onPacket(peer: number, p: Packet): void;
  onFinish(car: number, time: number): void;
  onLate(car: number, at: number): void;
  onGiveUp(car: number): void;
  onEnd(rows: Row[]): void;
  /** 방에서 떨어졌다 */
  onClosed(why: End | 'kicked'): void;
}
export interface PartyOptions {
  now?: () => number;
  /** 방 안의 사람끼리 직접 잇는 방법. 없으면 모두 방장이 전한다 */
  dial?: Dialer;
  /** 내 브라우저의 무작위 ID */
  id?: string;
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
  /** 그 브라우저의 무작위 ID */
  id: string | null;
  /** 나간다고 했는지 */
  bye: boolean;
  /** 방장이 없어졌을 때의 표 */
  vote: { host: number; pick: number; agree: readonly number[] } | null;
}

/**
 * 나뉜 한쪽(side)이 방을 이어도 되는지. all 은 나뉘기 전의 사람들로, 들어온 순서다.
 * 이어져 있던 한 명만 없어졌으면(lone) 그 사람의 문제로 본다. 아니면 더 많은 쪽, 같으면 가장 먼저 들어온 사람이 있는 쪽만 잇는다.
 */
export function mayCarryOn(side: readonly number[], all: readonly number[], lone = true): boolean {
  const missing = all.length - side.length;
  return missing === 0 || (missing === 1 && lone) || side.length > missing || (side.length === missing && side.includes(all[0]!));
}

/**
 * 한 방에 모인 사람들. 방장은 상태를 정해 모두에게 보내고, 손님은 받아서 따른다. 사람끼리는 서로 직접 잇고, 안 되는 쌍만 방장이 전한다.
 * 누가 보낸 말인지는 연결로 알기 때문에, 남의 번호를 적은 말은 버린다. 화면과 무관해서 그대로 테스트한다.
 */
export class Party {
  me = 0;
  state: RoomState;
  private readonly peers = new Map<number, Peer>();
  private round = 0;
  private racing = false;
  /** 이번 판의 AI 를 계산하는 사람 */
  private driver = 0;
  private closed = false;
  private entered: boolean;
  /** 모두가 같이 쓰는 시각과 내 시계의 차이. 방장이 바뀌어도 달리는 중에는 그대로다 */
  private base = 0;
  private ticked: number;
  private frozeAt = -Infinity;
  /** 이 방에서 추방된 사람. 방이 끝나면 잊는다 */
  private readonly shut = new Shut();
  /** 없어진 방장. said 면 나간다고 했고, 아니면 소식이 끊겼다 */
  private orphan: { host: number; said: boolean; since: number; all: number[]; pick: number; picked: number } | null = null;
  /** 아직 방장으로 치지 않는 사람이 방장이 됐다고 보낸 상태 */
  private readonly claims = new Map<number, { you: number; state: RoomState }>();
  private heir: string | null = null;
  /** 방장일 때, 요즘 소식이 끊긴 사람들 */
  private losses: { id: number; at: number }[] = [];
  private readonly now: () => number;

  constructor(
    host: boolean, first: Omit<RoomState, 'members' | 'rev' | 'racing' | 'host' | 'term' | 'next'> & { name: string },
    private readonly on: PartyEvents, private readonly o: PartyOptions = {},
  ) {
    this.now = o.now ?? (() => performance.now());
    const { name, ...rest } = first;
    this.state = { ...rest, host: 0, term: 0, next: 1, members: [{ id: 0, name, ready: true, away: false }], rev: 0, racing: false };
    this.entered = host;
    this.me = host ? 0 : -1;
    this.ticked = this.now();
  }

  get host(): boolean {
    return this.entered && this.state.host === this.me;
  }

  // ---- 연결
  /** 방장: 문을 지나온 손님을 맞는다 */
  admit(link: Link, guest: Guest): void {
    const { members, next, grid } = this.state;
    const id = next;
    const peer = this.meet(id);
    peer.id = guest.id;
    this.attach(id, link);
    // 번호가 AI 의 것까지 가면 비어 있는 번호부터 다시 쓴다
    let free = id + 1;
    if (free >= AI_ID) for (free = 1; free === id || members.some((m) => m.id === free) || grid.includes(free);) free++;
    this.change({ next: free, members: [...members, { id, name: guest.name, ready: false, away: false }] });
  }
  /** 손님: 방장과 이어졌다 */
  join(link: Link): void {
    // 방장의 번호는 첫 상태를 받으면 안다
    const wait = (text: unknown) => {
      const m = readParty(text);
      if (m?.t !== 'room' || m.state.host === m.you || this.closed) return;
      this.me = m.you;
      this.state = { ...m.state, members: m.state.members };
      this.meet(m.state.host);
      this.attach(m.state.host, link);
      link.onText(text);
    };
    link.onText = wait;
    link.onClose = () => this.close('lost');
  }

  private meet(id: number): Peer {
    let p = this.peers.get(id);
    if (!p) {
      const say = (m: PartyMsg) => this.say(id, m);
      p = { link: null, pulse: new Pulse(say, true, this.now, () => this.shared()), slow: false, heard: 0, dial: null, n: 0, tries: 0, next: 0, id: null, bye: false, vote: null };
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
      } else if (id === this.state.host && w.who !== id && !this.peers.get(w.who)?.link) this.cars(w.who, w.body);
    };
    this.say(id, { t: 'hi', id: this.o.id ?? '' });
  }
  /** 전해 달라는 말과 전해 온 말. 방장만 전할 수 있다 */
  private pass(from: number, who: number, body: string): void {
    if (this.host) {
      if (who !== from && who !== this.me) this.peers.get(who)?.link?.send(JSON.stringify({ t: 'relay', who: from, body } satisfies PartyMsg));
      return;
    }
    if (from !== this.state.host || who === from || !this.peers.has(who)) return;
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
    return car === peer || (peer === this.driver && peer === this.state.host && car >= AI_ID);
  }

  private say(id: number, m: PartyMsg): void {
    const p = this.peers.get(id);
    if (!p) return;
    const text = JSON.stringify(m);
    if (p.link) p.link.send(text);
    else if (!this.host && id !== this.state.host) this.peers.get(this.state.host)?.link?.send(JSON.stringify({ t: 'relay', who: id, body: text } satisfies PartyMsg));
  }
  private tell(m: PartyMsg): void {
    for (const id of this.peers.keys()) this.say(id, m);
  }

  /** 직접 이은 길이 끊겼다 */
  private unlinked(id: number): void {
    if (this.closed) return;
    if (this.host) this.drop(id, this.peers.get(id)?.bye ? 'left' : 'lost');
    else if (id === this.state.host) this.lose('lost');
    else {
      const p = this.peers.get(id);
      if (p) p.next = this.now() + 1000;
    }
  }

  /** 방의 사람들과 연결을 맞춘다 */
  private match(): void {
    const ids = this.state.members.map((m) => m.id);
    for (const id of ids) if (id !== this.me && !this.peers.has(id)) {
      this.meet(id);
      this.say(id, { t: 'hi', id: this.o.id ?? '' });
    }
    for (const id of [...this.peers.keys()]) if (!ids.includes(id)) this.forget(id);
    this.reach();
  }
  private forget(id: number): void {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    this.claims.delete(id);
    p.dial?.close();
    p.link?.close();
  }
  /** 아직 직접 이어지지 않은 손님에게 연결을 건다. 늦게 들어온 쪽이 건다 */
  private reach(): void {
    if (!this.o.dial || this.host || this.orphan) return;
    for (const [id, p] of this.peers) {
      if (id === this.state.host || id > this.me || p.link || p.dial || p.bye || p.tries >= DIALS || this.now() < p.next) continue;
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
    const fromHost = id === this.state.host;
    switch (m.t) {
      case 'bye':
        peer.bye = true;
        if (this.host) this.drop(id, 'left');
        else if (fromHost) this.lose('left');
        return;
      case 'close':
        peer.bye = true;
        if (this.host) this.drop(id, 'lost');
        else if (fromHost) this.close('lost');
        return;
      case 'hi': peer.id ??= m.id; return;
      case 'signal': return this.signal(id, peer, m.n, m.data);
      case 'slow': peer.slow = true; return;
      case 'orphan':
        peer.vote = m;
        if (this.orphan) this.inherit();
        return;
      case 'hit': if (this.owns(id, m.from)) this.on.onHit(id, m); return;
      case 'finish': if (this.owns(id, m.car)) this.on.onFinish(m.car, m.time); return;
      case 'late': return this.on.onLate(id, m.at);
      case 'giveup': return this.on.onGiveUp(id);
      case 'end': {
        if (id !== this.referee) return;
        this.on.onEnd(m.rows);
        if (this.host) this.change({ racing: false });
        return;
      }
      case 'room':
        if (!this.host && m.state.host === id) this.update(id, m.you, m.state);
        return;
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
    if (m.t === 'heir') this.heir = m.password;
    else if (m.t === 'start') this.go(m);
    else if (m.t === 'gone') {
      if (m.who === this.me) return this.close(m.why === 'kicked' ? 'kicked' : 'lost');
      const who = this.state.members.find((x) => x.id === m.who);
      if (!who) return;
      if (m.why === 'kicked') void this.remember(m.who);
      else this.forget(m.who);
      this.state = { ...this.state, members: this.state.members.filter((x) => x !== who) };
      this.on.onGone(who, m.why);
    }
  }

  /** 방장이 보낸 상태. 아직 방장으로 치지 않는 사람이 보냈으면 전 방장이 없어진 것을 알 때까지 미룬다 */
  private update(id: number, you: number, state: RoomState): void {
    const taken = id !== this.state.host;
    if (taken) {
      if (!this.orphan) {
        if (state.term > this.state.term) this.claims.set(id, { you, state });
        return;
      }
      if (state.term <= this.state.term || id === this.orphan.host) return;
    }
    if (you !== this.me) return;
    const was = this.entered ? this.state : null;
    this.entered = true;
    this.state = state;
    const said = this.orphan?.said;
    const gone = was?.members.filter((m) => !state.members.some((x) => x.id === m.id)) ?? [];
    const why = gone.map((m) => ((m.id === was!.host ? said : this.peers.get(m.id)?.bye) ? 'left' : 'lost'));
    if (taken) this.settled();
    this.match();
    gone.forEach((m, i) => this.on.onGone(m, why[i]!));
    this.on.onState(state, was);
  }
  /** 새 방장이 정해졌다 */
  private settled(): void {
    this.orphan = null;
    this.claims.clear();
    this.heir = null;
    for (const p of this.peers.values()) {
      p.vote = null;
      p.tries = 0;
      p.pulse.fresh(); // 방장이 쓰는 시각은 새 방장의 것으로 다시 잰다
    }
  }

  // ---- 나가기
  /** 방장: 그 사람을 방에서 뺀다 */
  private drop(id: number, why: Gone): void {
    const who = this.state.members.find((x) => x.id === id);
    if (!who || this.closed) return;
    // 내 연결이 끊긴 것을 그 사람이 나중에라도 알 수 있게 한다
    if (why === 'lost') this.say(id, { t: 'gone', who: id, why });
    this.forget(id);
    if (why === 'lost') {
      const now = this.now();
      this.losses = [...this.losses.filter((l) => now - l.at < TOGETHER), { id, at: now }];
      const rest = this.state.members.filter((m) => m !== who).map((m) => m.id);
      // 많은 사람과 한꺼번에 끊겼으면 끊긴 것은 나다. 저쪽에서 새 방장을 정한다
      if (!mayCarryOn(rest, [...rest, ...this.losses.map((l) => l.id)].sort((a, b) => a - b))) {
        this.tell({ t: 'close' });
        return this.close('lost');
      }
    }
    this.tell({ t: 'gone', who: id, why });
    this.on.onGone(who, why);
    const members = this.state.members.filter((x) => x.id !== id);
    const racing = this.state.racing && members.some((m) => this.state.grid.includes(m.id));
    this.change({ members, racing });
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
  /** 손님: 추방된 사람을 방이 끝날 때까지 기억해 둔다 */
  private async remember(id: number): Promise<void> {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    p.dial?.close();
    const ips = bannable(await this.look(p));
    this.shut.add(p.id, ips);
    p.link?.close();
  }
  /** 이 방에서 추방된 사람인지 */
  banned(guest: Guest, a: Addresses): boolean {
    return this.shut.has(guest.id, a);
  }

  /** 내가 나간다. 방장이면 다음 방장에게만 비밀번호를 넘긴다 */
  leave(password = ''): void {
    if (this.closed) return;
    this.closed = true;
    const heir = this.state.members.find((m) => m.id !== this.me);
    if (this.host && heir) this.say(heir.id, { t: 'heir', password });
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

  // ---- 방장이 없어졌을 때
  private lose(why: 'left' | 'lost'): void {
    if (this.orphan || this.closed) return;
    const { host, members } = this.state;
    // 내 컴퓨터가 멈췄다 깨어난 것이면 끊긴 것은 나다
    if (why === 'lost' && this.now() - this.frozeAt < SETTLE) return this.close('lost');
    // 나간다고 한 방장은 세지 않는다. 소식이 끊긴 것이면 저쪽에 아직 있을 수도 있다
    this.orphan = { host, said: why === 'left', since: this.now(), all: members.map((m) => m.id).filter((id) => why === 'lost' || id !== host), pick: -1, picked: 0 };
    this.inherit();
  }
  /** 남은 사람 가운데 가장 먼저 들어온 사람이 이어받는다. 정해질 때까지 tick 마다 부른다 */
  private inherit(beat = false): void {
    const { orphan } = this;
    if (!orphan) return;
    const now = this.now();
    if (now - orphan.since > SETTLE) return this.close('lost');
    const all = orphan.all.filter((id) => !this.peers.get(id)?.bye);
    const near = all.filter((id) => {
      if (id === this.me) return true;
      const p = this.peers.get(id);
      return id !== orphan.host && !!p?.link && now - p.heard < AUDIBLE;
    });
    const pick = near[0]!;
    // 표를 받을 때마다 다시 보내면 끝없이 주고받는다. tick 에서 부를 때나 고른 사람이 바뀌었을 때만 보낸다
    const vote = (id: number) => { const v = this.peers.get(id)?.vote; return v?.host === orphan.host ? v : null; };
    if (beat || pick !== orphan.pick) {
      const agree = orphan.all.filter(vote);
      for (const id of near) if (id !== this.me) this.say(id, { t: 'orphan', host: orphan.host, pick, agree });
    }
    if (pick !== orphan.pick) orphan.picked = now;
    orphan.pick = pick;
    if (pick !== this.me) {
      const c = this.claims.get(pick);
      if (c) this.update(pick, c.you, c.state);
      return;
    }
    // 들리는 사람이 모두 방장이 없어졌다고 해야 이어받는다. 방장이 둘이 되지 않게 한다
    const others = near.filter((id) => id !== this.me);
    if (!others.every(vote)) return;
    const side = near.filter((id) => id === this.me || vote(id)!.pick === this.me);
    // 나와는 막혀 있지만 방장이 없어진 것은 아는 사람은 저쪽에 없다. 서로 빼고 세면 방이 둘이 되므로 나보다 늦게 들어온 사람만 뺀다
    const agree = new Set(others.flatMap((id) => vote(id)!.agree));
    const rest = all.filter((id) => side.includes(id) || id < this.me || id === orphan.host || !agree.has(id));
    const missing = rest.find((id) => !side.includes(id));
    const lone = missing !== undefined && (missing === orphan.host || (this.peers.get(missing)?.heard ?? 0) > 0);
    if (mayCarryOn(side, rest, lone)) this.takeOver(side);
    else if (now - orphan.picked > DOUBT) this.close('lost');
  }
  private takeOver(side: readonly number[]): void {
    const { state, heir } = this;
    const old = this.orphan!;
    const keep = state.members.filter((m) => side.includes(m.id));
    const gone = state.members.filter((m) => !side.includes(m.id));
    const why = new Map(gone.map((m) => [m.id, (m.id === old.host ? old.said : this.peers.get(m.id)?.bye) ? 'left' as const : 'lost' as const]));
    this.settled();
    for (const m of gone) this.forget(m.id);
    const lostKey = state.secret && heir === null;
    this.state = {
      ...state, host: this.me, term: state.term + 1, members: keep.map((m) => (m.id === this.me ? { ...m, ready: true } : m)),
      // 비밀번호를 못 받았으면 다시 정할 때까지 잠가 둔다
      secret: state.secret && !lostKey, locked: state.locked || lostKey,
      racing: state.racing && keep.some((m) => state.grid.includes(m.id)),
    };
    this.losses = [];
    const now = this.state;
    for (const m of gone) this.on.onGone(m, why.get(m.id)!);
    this.on.onState(now, state);
    if (this.state === now) this.spread();
    this.on.onHost(lostKey ? null : heir ?? '');
  }

  /** 1초에 네 번쯤 부른다 */
  tick(): void {
    if (this.closed || !this.entered) return;
    const now = this.now();
    if (now - this.ticked > FROZE) this.frozeAt = now;
    this.ticked = now;
    for (const [id, p] of [...this.peers]) {
      if (this.peers.get(id) !== p) continue;
      const alive = p.pulse.tick();
      if (!alive && this.host) this.drop(id, 'lost');
      else if (!alive && id === this.state.host) this.lose('lost');
      else if (p.pulse.lagging() && !p.slow) {
        p.slow = true;
        this.say(id, { t: 'slow' });
      }
      // 직접 이은 길만 막혔으면 방장을 거친다
      if (!this.host && id !== this.state.host && p.link && !this.orphan && now - p.heard > QUIET && now - this.frozeAt > QUIET) {
        const { link } = p;
        p.link = null;
        p.next = now + REDIAL;
        link.close();
      }
      if (this.closed) return;
    }
    this.inherit(true);
    if (this.closed) return;
    this.reach();
    const lead = this.peers.get(this.state.host)?.pulse;
    if (lead?.steady && !this.racing && !this.orphan) this.base = lead.offset;
  }

  /** 모두가 같이 쓰는 시각 (ms). 방을 만든 사람의 시계에서 시작했다 */
  shared(t = this.now()): number {
    return t + this.base;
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
  /** 이번 판의 끝과 순위를 정하는 사람. 방장이 이번 판에 없으면 달리는 사람 가운데 가장 먼저 들어온 사람 */
  get referee(): number {
    const { host, members, grid } = this.state;
    return grid.includes(host) ? host : members.find((m) => grid.includes(m.id))?.id ?? host;
  }

  // ---- 방장이 정하는 것
  /** 방의 상태를 바꾼다. 레이스에 영향을 주는 것이 바뀌었으면 모두 다시 준비한다 */
  set(next: Partial<Omit<RoomState, 'members' | 'rev' | 'host' | 'term' | 'next'>>): void {
    const { state } = this;
    const key = (s: { rules: Rules; seed: string; finish: number | null }) => JSON.stringify([s.rules, s.seed, s.finish]);
    const again = key({ ...state, ...next }) !== key(state);
    this.change({
      ...next,
      ...(again && { rev: state.rev + 1, members: this.unready() }),
    });
  }
  private unready(): Member[] {
    return this.state.members.map((m) => ({ ...m, ready: m.id === this.state.host }));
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
    this.driver = this.state.host;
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
    if (this.host) this.change({ racing: false });
  }

  // ---- 손님과 방장이 모두 하는 것
  /** 방 화면으로 돌아왔다. 이번 판의 소식은 더 받지 않는다 */
  rest(): void {
    this.race(false);
  }
  setReady(on: boolean): void {
    this.say(this.state.host, { t: 'ready', on, rev: this.state.rev });
  }
  setAway(on: boolean): void {
    if (this.host) this.mark(this.me, { away: on });
    else this.say(this.state.host, { t: 'away', on });
  }
  finish(car: number, time: number): void { this.tell({ t: 'finish', car, time }); }
  late(at: number): void { this.tell({ t: 'late', at }); }
  giveUp(): void { this.tell({ t: 'giveup' }); }
  hit(peer: number, h: Omit<Knock, 't'>): void { this.say(peer, { t: 'hit', ...h }); }
  cast(peer: number, p: Omit<Packet, 'round'>): void {
    const data = packCars({ ...p, round: this.round });
    const { link } = this.peers.get(peer) ?? {};
    if (link) link.fast(data);
    else if (!this.host) this.peers.get(this.state.host)?.link?.fast(wrapCars(peer, data));
  }
}
