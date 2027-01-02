import type { Addresses } from './address';
import { Pulse } from './pulse';
import { readMsg, type Msg } from './wire';

declare const __BUILD__: string;
/** 서로의 게임이 조금이라도 다르면 차가 다르게 움직인다. 배포할 때마다 바뀐다 */
export const VERSION = typeof __BUILD__ === 'string' ? __BUILD__ : 'dev';

/** 두 컴퓨터를 잇는 선. 글자는 꼭, 순서대로 도착하고, fast 는 늦거나 잃어버려도 다시 보내지 않는다 */
export interface Link {
  send(text: string): void;
  fast(data: ArrayBuffer): void;
  close(): void;
  onText: (text: unknown) => void;
  onFast: (data: unknown) => void;
  onClose: () => void;
  /** 서로의 공인 IP */
  addresses?: () => Promise<Addresses>;
}

/** old: 버전이 다름, full: 자리가 없음, locked: 방을 잠금, tries: 비밀번호를 여러 번 틀림, banned: 추방된 사람, left: 상대가 나감, lost: 소식이 끊김 */
export type End = 'old' | 'full' | 'locked' | 'tries' | 'banned' | 'left' | 'lost';
export interface Guest { name: string; id: string }

/** 비밀번호를 이만큼 틀리면 연결을 끊고 잠시 막는다 */
export const TRIES = 5;
const BLOCK = 60000; // 막아 두는 시간 (ms)
const MANY = 20; // ID 를 바꿔 가며 시도해도, 1분 동안 모두 더해 이만큼 틀리면 잠시 아무도 못 맞힌다
const WAIT = 120000; // 비밀번호를 적는 동안 기다려 주는 시간
const HELLO = 10000; // 인사도 없는 연결을 기다려 주는 시간
const LOOKS = 6; // IP 가 늦게 읽힐 수 있어서 이만큼 다시 본다
const LOOK_EVERY = 250;
const CROWD = 12; // 문 앞에서 한꺼번에 기다릴 수 있는 사람 수

interface Caller {
  link: Link; pulse: Pulse; guest: Guest | null; tries: number; since: number;
  /** 추방된 사람이 아닌 것을 봤는지 */
  known: boolean;
  at: Addresses;
}
const NOWHERE: Addresses = { theirs: [], mine: [] };

/**
 * 방의 문. 방장이 온 사람의 버전, 자리, 비밀번호를 확인하고 들여보낸다.
 * 맞기 전에는 방에 대해 아무것도 보내지 않는다. Duel 과 Custom Match 가 같이 쓴다.
 */
export class Door {
  /** 비었으면 비밀번호가 없다 */
  password = '';
  locked = false;
  private readonly callers = new Set<Caller>();
  /** 막아 둔 ID 와 풀리는 시각 */
  private readonly blocked = new Map<string, number>();
  private wrongs: number[] = [];

  constructor(private readonly o: {
    full: () => boolean;
    /** 들여보낸다. 이 안에서 선의 주인을 바꾼다 */
    admit: (link: Link, guest: Guest) => void;
    /** 버전이 달라서 돌려보냈다 */
    onOld?: () => void;
    /** 추방된 사람인지. 비밀번호보다 먼저 본다 */
    banned?: (guest: Guest, a: Addresses) => boolean;
    version?: string;
  }, private readonly now: () => number = () => performance.now()) {}

  knock(link: Link): void {
    const say = (m: Msg) => link.send(JSON.stringify(m));
    const c: Caller = { link, pulse: new Pulse(say, false, this.now), guest: null, tries: 0, since: this.now(), known: false, at: NOWHERE };
    if (this.callers.size >= CROWD) return this.refuse(c, 'full');
    this.callers.add(c);
    link.onFast = () => {};
    link.onClose = () => { this.callers.delete(c); };
    link.onText = (text) => {
      const m = readMsg(text);
      if (!m || !this.callers.has(c)) return;
      c.pulse.heard();
      if (!c.pulse.take(m)) this.take(c, m);
    };
  }

  private take(c: Caller, m: Msg): void {
    if (m.t === 'bye') {
      this.callers.delete(c);
      c.link.close();
    } else if (m.t === 'hello' && !c.guest) {
      if (m.v !== (this.o.version ?? VERSION)) {
        this.refuse(c, 'old');
        this.o.onOld?.();
        return;
      }
      c.guest = { name: m.name, id: m.id };
      if (this.o.banned) void this.look(c);
      else this.meet(c);
    } else if (m.t === 'pass' && c.guest && c.known) {
      if (this.shut(c.guest.id)) return this.refuse(c, 'tries');
      if (!this.password || m.text === this.password) return this.enter(c);
      this.wrongs.push(this.now());
      if (++c.tries < TRIES) return this.ask(c);
      this.blocked.set(c.guest.id, this.now() + BLOCK);
      this.refuse(c, 'tries');
    }
  }

  /** 추방된 사람이 아닌지 본 다음에 맞는다. IP 를 못 읽으면 ID 만 본다 */
  private async look(c: Caller): Promise<void> {
    const { guest, link } = c;
    for (let i = 0; i < LOOKS; i++) {
      c.at = await link.addresses?.().catch(() => undefined) ?? NOWHERE;
      if (!this.callers.has(c)) return;
      if (this.o.banned!(guest!, c.at)) return this.refuse(c, 'banned');
      if ((c.at.theirs.length && c.at.mine.length) || !link.addresses) break;
      await new Promise((r) => setTimeout(r, LOOK_EVERY));
    }
    if (this.callers.has(c)) this.meet(c);
  }

  private meet(c: Caller): void {
    c.known = true;
    if (this.shut(c.guest!.id)) return this.refuse(c, 'tries');
    if (!this.password || this.locked || this.o.full()) return this.enter(c);
    this.ask(c);
  }

  private ask(c: Caller): void {
    c.link.send(JSON.stringify({ t: 'ask', left: TRIES - c.tries } satisfies Msg));
  }

  private shut(id: string): boolean {
    const now = this.now();
    this.wrongs = this.wrongs.filter((t) => now - t < BLOCK);
    for (const [who, until] of this.blocked) if (until <= now) this.blocked.delete(who);
    return this.blocked.has(id) || this.wrongs.length >= MANY;
  }

  private enter(c: Caller): void {
    // 비밀번호를 적는 사이에 추방됐을 수 있다
    if (this.o.banned?.(c.guest!, c.at)) return this.refuse(c, 'banned');
    if (this.locked) return this.refuse(c, 'locked');
    if (this.o.full()) return this.refuse(c, 'full');
    this.callers.delete(c);
    c.link.send(JSON.stringify({ t: 'in' } satisfies Msg));
    this.o.admit(c.link, c.guest!);
  }

  private refuse(c: Caller, why: 'old' | 'full' | 'locked' | 'tries' | 'banned'): void {
    this.callers.delete(c);
    c.link.onText = c.link.onFast = c.link.onClose = () => {};
    c.link.send(JSON.stringify({ t: why } satisfies Msg));
    setTimeout(() => c.link.close(), 1000); // 마지막 말이 도착할 시간을 준다
  }

  /** 1초에 네 번쯤 부른다 */
  tick(): void {
    for (const c of this.callers) {
      if (c.pulse.tick() && this.now() - c.since < (c.guest ? WAIT : HELLO)) continue;
      this.callers.delete(c);
      c.link.close();
    }
  }

  close(): void {
    for (const c of this.callers) {
      c.link.send(JSON.stringify({ t: 'bye' } satisfies Msg));
      c.link.close();
    }
    this.callers.clear();
  }
}

/** 문 앞에 선 손님 */
export class Visitor {
  private done = false;
  private readonly pulse: Pulse;

  constructor(private readonly link: Link, me: Guest & { version?: string }, private readonly on: {
    /** 비밀번호를 물어본다. left 는 남은 기회 */
    onAsk(left: number): void;
    /** 들어갔다. 이 안에서 선의 주인을 바꾼다 */
    onIn(link: Link): void;
    onEnd(why: End): void;
  }, now: () => number = () => performance.now()) {
    this.pulse = new Pulse((m) => this.say(m), false, now);
    link.onClose = () => this.end('lost');
    link.onText = (text) => {
      const m = readMsg(text);
      if (!m || this.done) return;
      this.pulse.heard();
      if (this.pulse.take(m)) return;
      if (m.t === 'ask') on.onAsk(m.left);
      else if (m.t === 'in') {
        this.done = true;
        on.onIn(link);
      } else if (m.t === 'bye') this.end('left');
      else if (m.t === 'old' || m.t === 'full' || m.t === 'locked' || m.t === 'tries' || m.t === 'banned') this.end(m.t);
    };
    this.say({ t: 'hello', v: me.version ?? VERSION, name: me.name, id: me.id });
  }

  private say(m: Msg): void {
    this.link.send(JSON.stringify(m));
  }
  answer(text: string): void {
    if (!this.done) this.say({ t: 'pass', text });
  }
  tick(): void {
    if (!this.done && !this.pulse.tick()) this.end('lost');
  }
  leave(): void {
    if (this.done) return;
    this.say({ t: 'bye' });
    this.done = true;
    this.link.close();
  }
  private end(why: End): void {
    if (this.done) return;
    this.done = true;
    this.link.close();
    this.on.onEnd(why);
  }
}
