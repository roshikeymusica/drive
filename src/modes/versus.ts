import { LEVELS, type Level } from '../config/ai';
import { defaultTuning } from '../config/tuning';
import { seedFromText } from '../core/random';
import type { Choice } from '../ui/picker';
import type { Ground } from '../vehicle/physics';
import { Field } from './field';
import { Match } from './match';
import type { Race } from './race';

const ORDER: readonly Level[] = ['easy', 'normal', 'hard'];

/** 난이도를 골라 AI 와 겨루는 레이스 */
export abstract class Versus extends Match {
  protected readonly ranked = true;
  /** 준비 화면의 제목과 설명 */
  protected abstract readonly title: string;
  protected abstract readonly about: string;
  protected abstract readonly rivalCount: number;
  /** 마지막에 고른 난이도. 다시 하기에서도 그대로 쓴다 */
  private level: Level = 'normal';

  /** 난이도 위에 놓는 버튼 */
  protected first(): Choice[] {
    return [];
  }

  protected get levelName(): string {
    return LEVELS[this.level].name;
  }

  protected showReady(): void {
    const starts = ORDER.map((level): Choice => ({
      name: LEVELS[level].name,
      run: () => { this.level = level; this.start(); },
    }));
    const first = this.first();
    this.ui.openReady(this.title, `${this.about}. R 로 복귀하면 1초 동안 시동이 꺼져요`,
      [...first, ...starts, ...this.more()], null, first.length + ORDER.indexOf(this.level));
  }

  protected makeField(race: Race, ground: Ground): Field {
    return new Field(race, ground, defaultTuning(), seedFromText(this.seed), this.level, this.rivalCount);
  }
}
