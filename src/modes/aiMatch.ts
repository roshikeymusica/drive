import { LEVELS, type Level } from '../config/ai';
import { defaultTuning } from '../config/tuning';
import { seedFromText } from '../core/random';
import type { Choice } from '../ui/picker';
import type { Ground } from '../vehicle/physics';
import { Field } from './field';
import { Match } from './match';
import { formatTime, type Race } from './race';

const ORDER: readonly Level[] = ['easy', 'normal', 'hard'];

/** AI 11대와 겨루는 레이스 */
export class AiMatch extends Match {
  readonly id = 'ai';
  protected readonly ranked = true;
  /** 마지막에 고른 난이도. 다시 하기에서도 그대로 쓴다 */
  private level: Level = 'normal';

  protected showReady(): void {
    const starts = ORDER.map((level): Choice => ({
      name: LEVELS[level].name,
      run: () => { this.level = level; this.start(); },
    }));
    this.ui.openReady('AI Match', '난이도를 고르면 AI 11대와 약 10km 를 겨뤄요. R 로 복귀하면 1초 동안 시동이 꺼져요',
      [...starts, ...this.more()], null, ORDER.indexOf(this.level));
  }

  protected makeField(race: Race, ground: Ground): Field {
    return new Field(race, ground, defaultTuning(), seedFromText(this.seed), this.level);
  }

  protected resultText(time: number): [string, string] {
    return [`${this.rankNumber}위`, `기록 ${formatTime(time)}, ${LEVELS[this.level].name} 난이도예요`];
  }
}
