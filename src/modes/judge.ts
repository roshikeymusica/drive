import type { Row } from '../net/partyWire';

const GRACE = 3; // 답이 없는 사람을 이만큼 더 기다린다 (초)

/**
 * 레이스가 언제 끝나고 순위가 어떻게 되는지를 정한다. 모두가 갖고 있지만 한 명(Party.referee)만 정하고 나머지는 결과를 받는다.
 * 그 사람이 나가면 다음 사람이 자기 것으로 이어서 정한다.
 * 통과한 기록은 늦게 도착할 수 있어서, 아직 달리는 사람이 "그 시각까지 못 들어갔다"고 답할 때까지 기다린다. 시각은 출발한 뒤의 초.
 */
export class Judge {
  private readonly times = new Map<number, number>();
  private readonly outs = new Map<number, 'gaveup' | 'left'>();
  private readonly lates = new Map<number, number>();

  /** cars 는 출발 자리 순서. duel 이면 누구든 먼저 들어오는 순간, 아니면 첫 차가 들어오고 limit 초 뒤에 끝난다 */
  constructor(private cars: readonly number[], private readonly people: readonly number[], private readonly duel: boolean, private readonly limit: number | null) {}

  finish(car: number, time: number): void {
    if (this.cars.includes(car) && !this.times.has(car) && !this.outs.has(car)) this.times.set(car, time);
  }
  quit(car: number, how: 'gaveup' | 'left'): void {
    // 통과한 뒤에 나간 사람의 기록은 남는다
    if (this.cars.includes(car) && !this.times.has(car) && this.outs.get(car) !== 'left') this.outs.set(car, how);
  }
  /** AI 를 계산하던 사람이 나갔다. 아직 못 들어온 AI 는 없던 것으로 한다 */
  drop(car: number): void {
    if (!this.times.has(car)) this.cars = this.cars.filter((c) => c !== car);
  }
  late(car: number, at: number): void {
    this.lates.set(car, Math.max(at, this.lates.get(car) ?? 0));
  }

  /** 이 시각이 지나서 들어온 차는 통과한 것으로 치지 않는다. 아직 모르면 null */
  get deadline(): number | null {
    const first = Math.min(...this.times.values());
    if (first === Infinity) return null;
    return this.duel ? first : this.limit === null ? null : first + this.limit;
  }

  over(now: number): boolean {
    const { deadline } = this;
    if (deadline !== null && now > deadline + GRACE) return true;
    // 둘이 겨루다 한쪽이 포기하면 바로 끝난다. 나간 것이면 남은 사람은 계속 달린다
    if (this.duel && [...this.outs.values()].includes('gaveup')) return true;
    return this.people.every((id) => this.times.has(id) || this.outs.has(id) || (deadline !== null && (this.lates.get(id) ?? -1) >= deadline));
  }

  /** gap 은 그 차가 결승선까지 남긴 거리 */
  rows(gap: (car: number) => number): Row[] {
    const { deadline } = this;
    const rows = this.cars.map((car): Row => {
      const time = this.times.get(car) ?? null;
      const ok = time !== null && (deadline === null || time <= deadline);
      return { car, time: ok ? time : null, gap: ok ? 0 : Math.max(0, gap(car)), out: this.outs.get(car) ?? null };
    });
    const rank = (r: Row) => (r.time !== null ? 0 : r.out === null ? 1 : r.out === 'gaveup' ? 2 : 3);
    return rows.sort((a, b) => rank(a) - rank(b) || (a.time ?? 0) - (b.time ?? 0) || a.gap - b.gap);
  }
}
