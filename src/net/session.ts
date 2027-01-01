import { cleanName, readMsg, readSnapshot, packSnapshot, type Hit, type Msg, type Snapshot } from './wire';

/** 두 컴퓨터를 잇는 선. 글자는 꼭, 순서대로 도착하고, fast 는 늦거나 잃어버려도 다시 보내지 않는다 */
export interface Link {
  send(text: string): void;
  fast(data: ArrayBuffer): void;
  close(): void;
  onText: (text: unknown) => void;
  onFast: (data: unknown) => void;
  onClose: () => void;
}

/** old: 버전이 다름, full: 자리가 없음, left: 상대가 나감, lost: 소식이 끊김 */
export type End = 'old' | 'full' | 'left' | 'lost';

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

const SILENT = 5000; // 이만큼 소식이 없으면 끊긴 것으로 본다 (ms)
const SLOW = 200; // 왕복 지연이 이보다 긴 상태가
const SLOW_FOR = 2000; // 이만큼 이어지면 충돌을 끈다
const LEAD = 3600; // 시작을 누르고 출발할 때까지. 3, 2, 1 을 세고도 알림이 도착할 여유가 있다
const SAMPLES = 20;

/** 친구와의 대화. 인사, 시계 맞추기, 준비와 출발, 끊김을 맡는다. 화면과 무관해서 그대로 테스트한다 */
export class Session {
  peerName = cleanName('');
  peerSeed: string | null = null;
  away = false;
  /** 연결이 느려서 이번 판의 충돌을 껐는지 */
  slow = false;
  open = false;
  round = 0;
  private racing = false;
  private ended = false;
  private offset = 0;
  private samples: { rtt: number; offset: number }[] = [];
  private slowSince: number | null = null;
  private heard: number;
  private ticked: number;

  constructor(
    private readonly link: Link, readonly host: boolean, private readonly me: { name: string; seed: string; version: string },
    private readonly on: SessionEvents, private readonly now: () => number = () => performance.now(),
  ) {
    this.heard = this.ticked = now();
    link.onText = (text) => { const m = readMsg(text); if (m && !this.ended) this.take(m); };
    link.onFast = (data) => {
      const s = readSnapshot(data);
      if (!s || this.ended || !this.racing || s.round !== (this.round & 255)) return;
      this.heard = this.now();
      on.onSnapshot(s);
    };
    link.onClose = () => this.end('lost');
    if (!host) this.say({ t: 'hello', v: me.version, name: me.name });
  }

  private say(m: Msg): void {
    if (!this.ended) this.link.send(JSON.stringify(m));
  }

  /** 두 컴퓨터가 같이 쓰는 시각 (ms). 방장의 시계가 기준이다 */
  shared(t = this.now()): number {
    return t + this.offset;
  }
  /** 왕복 지연 (ms) */
  get rtt(): number {
    const last = this.samples.slice(-5).map((s) => s.rtt).sort((a, b) => a - b);
    return last[last.length >> 1] ?? 0;
  }

  /** 1초에 네 번쯤 부른다 */
  tick(): void {
    if (this.ended) return;
    const now = this.now();
    // 내 컴퓨터가 멈췄다 깨어났으면, 밀린 소식을 읽을 시간을 준다
    if (now - this.ticked > 1500) this.heard = Math.max(this.heard, now - SILENT + 2000);
    this.ticked = now;
    if (now - this.heard > SILENT) {
      this.end('lost');
      return;
    }
    this.say({ t: 'ping', a: now });
    if (!this.racing || this.slow || this.rtt <= SLOW) this.slowSince = null;
    else if (now - (this.slowSince ??= now) >= SLOW_FOR) {
      this.slow = true;
      this.say({ t: 'slow' });
    }
  }

  private take(m: Msg): void {
    this.heard = this.now();
    if (m.t === 'bye') return this.end('left');
    if (m.t === 'ping') return this.say({ t: 'pong', a: m.a, b: this.now() });
    if (m.t === 'pong') return this.measure(m.a, m.b);
    if (!this.open) {
      if (this.host && m.t === 'hello') {
        if (m.v !== this.me.version) {
          this.say({ t: 'old' });
          return this.end('old', true);
        }
        this.say({ t: 'welcome', name: this.me.name, seed: this.me.seed });
        this.greet(m.name, null);
      } else if (!this.host && m.t === 'welcome') this.greet(m.name, m.seed);
      else if (!this.host && (m.t === 'old' || m.t === 'full')) this.end(m.t);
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

  private measure(a: number, b: number): void {
    const now = this.now();
    const rtt = now - a;
    if (rtt < 0 || rtt > 60000) return;
    this.samples.push({ rtt, offset: b - (a + now) / 2 });
    if (this.samples.length > SAMPLES) this.samples.shift();
    // 왕복이 가장 빨랐던 때가 가장 정확하다. 달리는 중에는 시각이 튀지 않게 바꾸지 않는다
    if (!this.host && !this.racing) this.offset = this.samples.reduce((x, y) => (y.rtt < x.rtt ? y : x)).offset;
  }

  map(seed: string): void {
    this.me.seed = seed;
    this.peerSeed = null;
    this.say({ t: 'map', seed });
  }
  ready(seed: string): void {
    this.racing = false;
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
    this.racing = true;
    this.slow = false;
    this.slowSince = this.peerSeed = null;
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
    return this.now() - this.heard;
  }

  /** 내가 나간다 */
  leave(): void {
    if (this.ended) return;
    this.say({ t: 'bye' });
    this.ended = true;
    this.open = false;
    this.link.close();
  }

  private end(why: End, later = false): void {
    if (this.ended) return;
    this.ended = true;
    this.open = false;
    // 마지막 말이 도착할 시간을 준다
    if (later) setTimeout(() => this.link.close(), 1000);
    else this.link.close();
    this.on.onEnd(why);
  }
}
