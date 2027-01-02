const SILENT = 5000; // 이만큼 소식이 없으면 끊긴 것으로 본다 (ms)
const SLOW = 200; // 왕복 지연이 이보다 긴 상태가
const SLOW_FOR = 2000; // 이만큼 이어지면 충돌을 끈다
const SAMPLES = 20;

export type Beat = { t: 'ping'; a: number } | { t: 'pong'; a: number; b: number };

/** 연결 하나의 맥박. 살아 있는지, 얼마나 느린지, 상대의 시계가 얼마나 다른지를 잰다 */
export class Pulse {
  /** 달리는 중에는 시각이 튀지 않게 시계를 바꾸지 않는다 */
  racing = false;
  /** 상대가 알려 준 시각과 내 시계의 차이 (ms) */
  offset = 0;
  private samples: { rtt: number; offset: number }[] = [];
  private slowSince: number | null = null;
  private last: number;
  private ticked: number;

  /** follow 면 상대의 시계를 따른다 */
  constructor(
    private readonly say: (m: Beat) => void, private readonly follow: boolean, private readonly now: () => number,
    /** 상대에게 알려 주는 내 시각 */
    private readonly stamp: () => number = now,
  ) {
    this.last = this.ticked = now();
  }

  /** 무엇이든 받았을 때 */
  heard(): void {
    this.last = this.now();
  }
  /** 소식이 끊긴 지 얼마나 됐는지 (ms) */
  get silence(): number {
    return this.now() - this.last;
  }
  /** 두 컴퓨터가 같이 쓰는 시각 (ms) */
  shared(t = this.now()): number {
    return t + this.offset;
  }
  /** 왕복 지연 (ms) */
  get rtt(): number {
    const last = this.samples.slice(-5).map((s) => s.rtt).sort((a, b) => a - b);
    return last[last.length >> 1] ?? 0;
  }
  /** 시계를 맞출 만큼 재 봤는지 */
  get steady(): boolean {
    return this.samples.length >= 3;
  }

  /** 잰 것을 지우고 다시 잰다 */
  fresh(): void {
    this.samples = [];
  }

  /** 1초에 네 번쯤 부른다. 끊긴 것으로 보이면 false */
  tick(): boolean {
    const now = this.now();
    // 내 컴퓨터가 멈췄다 깨어났으면, 밀린 소식을 읽을 시간을 준다
    if (now - this.ticked > 1500) this.last = Math.max(this.last, now - SILENT + 2000);
    this.ticked = now;
    if (now - this.last > SILENT) return false;
    this.say({ t: 'ping', a: now });
    return true;
  }

  /** 느린 상태가 이어지고 있는지. tick 다음에 부른다 */
  lagging(): boolean {
    if (!this.racing || this.rtt <= SLOW) {
      this.slowSince = null;
      return false;
    }
    return this.now() - (this.slowSince ??= this.now()) >= SLOW_FOR;
  }

  /** 맥박이면 처리하고 true */
  take(m: { t: string }): boolean {
    if (m.t === 'ping') this.say({ t: 'pong', a: (m as Beat).a, b: this.stamp() });
    else if (m.t === 'pong') this.measure((m as Beat & { t: 'pong' }).a, (m as Beat & { t: 'pong' }).b);
    else return false;
    return true;
  }

  private measure(a: number, b: number): void {
    const now = this.now();
    const rtt = now - a;
    if (rtt < 0 || rtt > 60000) return;
    this.samples.push({ rtt, offset: b - (a + now) / 2 });
    if (this.samples.length > SAMPLES) this.samples.shift();
    // 왕복이 가장 빨랐던 때가 가장 정확하다
    if (this.follow && !this.racing) this.offset = this.samples.reduce((x, y) => (y.rtt < x.rtt ? y : x)).offset;
  }
}
