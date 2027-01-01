import { AI } from '../config/ai';
import { formatTime, type Race } from './race';
import { Versus } from './versus';

/** AI 11대와 겨루는 레이스 */
export class AiMatch extends Versus {
  readonly id = 'ai';
  protected readonly listed = true;
  protected readonly title = 'AI Match';
  protected readonly about = '난이도를 고르면 AI 11대와 약 10km 를 겨뤄요';
  protected readonly rivalCount = AI.count;

  protected resultText(race: Race): [string, string] {
    return [`${race.rank}위`, `기록 ${formatTime(race.me.finish!)}, ${this.levelName} 난이도예요`];
  }
}
