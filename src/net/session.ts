import type { End, Link } from './door';
import { Pulse } from './pulse';
import { cleanName, readMsg, readSnapshot, packSnapshot, type Hit, type Msg, type Snapshot } from './wire';

export interface SessionEvents {
  /** 인사가 끝났다. 손님에게는 방장의 시드가 온다 */
  onOpen(seed: string | null): void;
  onMap(seed: string): void;
  /** 상대가 맵을 다 불러왔거나, 다시 준비하고 있다 */
  onReady(): void;
  onStart(at: number): void;
  onHit(hit: Hit): void;
  onSnapshot(s: Snapshot): void;
  onFinish(time: number): void;
  /** 내가 통과했을 때 상대는 아직이었다 */
  onBehind(): void;
  onGiveUp(): void;
  onEnd(why: End): void;
}

/** 시작을 누르고 출발할 때까지 (ms). 3, 2, 1 을 세고도 알림이 도착할 여유가 있다 */
export const LEAD = 3600;

/** 친구와의 대화. 인사, 시계 맞추기, 준비와 출발, 끊김을 맡는다. 화면과 무관해서 그대로 테스트한다 */
export class Session {
  peerName = cleanName('');
  peerSeed: string | null = null;
  away = false;
  /** 연결이 느려서 이번 판의 충돌을 껐는지 */
  slow = false;
  open = false;
  round = 0;
  private ended = false;
  private readonly pulse: Pulse;

  constructor(
    private readonly link: Link, readonly host: boolean, private readonly me: { name: string; seed: string },
    private readonly on: SessionEvents, private readonly now: () => number = () => performance.now(),
  ) {
    this.pulse = new Pulse((m) => this.say(m), !host, now);
    link.onText = (text) => { const m = readMsg(text); if (m && !this.ended) this.take(m); };
    link.onFast = (data) => {
      const s = readSnapshot(data);
      if (!s || this.ended || !this.pulse.racing || s.round !== (this.round & 255)) return;
      this.pulse.heard();
      on.onSnapshot(s);
    };
    link.onClose = () => this.end('lost');
  }

  /** 방장이 문(door.ts)을 지나온 손님에게 인사한다. 손님은 이 인사를 기다린다 */
  welcome(name: string): void {
    this.say({ t: 'welcome', name: this.me.name, seed: this.me.seed });
    this.greet(name, null);
  }

  private say(m: Msg): void {
    if (!this.ended) this.link.send(JSON.stringify(m));
  }

  /** 두 컴퓨터가 같이 쓰는 시각 (ms). 방장의 시계가 기준이다 */
  shared(t = this.now()): number {
    return this.pulse.shared(t);
  }
  /** 왕복 지연 (ms) */
  get rtt(): number {
    return this.pulse.rtt;
  }

  /** 1초에 네 번쯤 부른다 */
  tick(): void {
    if (this.ended) return;
    if (!this.pulse.tick()) return this.end('lost');
    if (this.pulse.lagging() && !this.slow) {
      this.slow = true;
      this.say({ t: 'slow' });
    }
  }

  private take(m: Msg): void {
    this.pulse.heard();
    if (m.t === 'bye') return this.end('left');
    if (this.pulse.take(m)) return;
    if (!this.open) {
      if (!this.host && m.t === 'welcome') this.greet(m.name, m.seed);
      return;
    }
    switch (m.t) {
      case 'map':
        if (this.host) return;
        this.peerSeed = null;
        return this.on.onMap(m.seed);
      case 'ready':
        this.peerSeed = m.seed;
        return this.on.onReady();
      case 'start':
        if (!this.host) this.begin(m.at, m.round);
        return;
      case 'away':
        this.away = m.on;
        return;
      case 'slow':
        this.slow = true;
        return;
      case 'hit': return this.on.onHit(m);
      case 'finish': return this.on.onFinish(m.time);
      case 'behind': return this.on.onBehind();
      case 'giveup': return this.on.onGiveUp();
    }
  }

  private greet(name: string, seed: string | null): void {
    this.open = true;
    this.peerName = name;
    this.on.onOpen(seed);
  }

  map(seed: string): void {
    this.me.seed = seed;
    this.peerSeed = null;
    this.say({ t: 'map', seed });
  }
  ready(seed: string): void {
    this.pulse.racing = false;
    this.say({ t: 'ready', seed });
  }
  /** 방장만 부른다 */
  start(): void {
    const at = this.shared() + LEAD;
    this.say({ t: 'start', at, round: this.round + 1 });
    this.begin(at, this.round + 1);
  }
  private begin(at: number, round: number): void {
    this.round = round;
    this.pulse.racing = true;
    this.slow = false;
    this.peerSeed = null;
    this.on.onStart(at);
  }

  snapshot(s: Omit<Snapshot, 'round'>): void {
    if (!this.ended) this.link.fast(packSnapshot({ ...s, round: this.round }));
  }
  hit(h: Omit<Hit, 't'>): void { this.say({ t: 'hit', ...h }); }
  finish(time: number): void { this.say({ t: 'finish', time }); }
  behind(): void { this.say({ t: 'behind' }); }
  giveUp(): void { this.say({ t: 'giveup' }); }
  setAway(on: boolean): void { this.say({ t: 'away', on }); }

  /** 소식이 끊긴 지 얼마나 됐는지 (ms) */
  get silence(): number {
    return this.pulse.silence;
  }

  /** 내가 나간다 */
  leave(): void {
    if (this.ended) return;
    this.say({ t: 'bye' });
    this.ended = true;
    this.open = false;
    this.link.close();
  }

  private end(why: End): void {
    if (this.ended) return;
    this.ended = true;
    this.open = false;
    this.link.close();
    this.on.onEnd(why);
  }
}
