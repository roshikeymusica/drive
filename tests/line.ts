import type { Link } from '../src/net/door';

export const START = 50000;

/** 지연과 손실을 흉내 내는 선. 시간은 test 가 돌린다 */
export class Wire {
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
