import { Match, type Handlers, type MatchUi } from './match';
import { formatTime, type Race } from './race';
import type { Records } from './records';

/** 혼자 달려 내 최고 기록을 깨는 레이스 */
export class TimeMatch extends Match {
  readonly id = 'time';
  protected readonly ranked = false;
  protected readonly listed = false;
  /** 방금 세운 기록의 순위. 3위 안에 못 들었으면 null */
  private place: number | null = null;

  constructor(ui: MatchUi, on: Handlers, private readonly records: Records) {
    super(ui, on);
  }

  protected showReady(): void {
    const best = this.records.load();
    const choices = this.readyChoices();
    if (best.length) choices.push({ name: '최고 기록 모두 삭제', small: true, run: () => this.askClear() });
    this.ui.openReady('Time Match', '결승선까지 약 10km, 내 최고 기록을 깨 보세요. 도로로 복귀하면 1초 동안 시동이 꺼져요', choices, best);
  }

  private askClear(): void {
    this.ui.openReady('모두 삭제할까요?', '최고 기록을 모두 지워요. 지운 기록은 되돌릴 수 없어요', [
      { name: '취소', run: () => this.showReady() },
      { name: '모두 삭제', run: () => { this.records.clear(); this.showReady(); } },
    ], this.records.load());
  }

  protected finished(time: number): void {
    this.place = this.records.add(time, this.seed);
  }

  protected resultText(race: Race): [string, string] {
    const note = this.place === 1 ? '새로운 최고 기록이에요!'
      : this.place ? `내 기록 중 ${this.place}위예요`
        : `내 최고 기록은 ${formatTime(this.records.load()[0]!.time)} 이에요`;
    return [formatTime(race.me.finish!), note];
  }
}
