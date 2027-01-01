import type { Course } from '../world/gen/course';
import { Race } from './race';
import { Versus } from './versus';

/** AI 한 대와 겨루는 레이스. 누구든 먼저 통과하면 끝나고, 승자만 보여 준다 */
export class DuelMatch extends Versus {
  readonly id = 'duel';
  protected readonly listed = false;
  protected readonly title = 'Duel Match';
  protected readonly about = '난이도를 고르면 AI 한 대와 겨뤄요. 약 10km 를 달려 먼저 들어오는 쪽이 이겨요';
  protected readonly rivalCount = 1;

  protected makeRace(course: Course): Race {
    return new Race(course, true);
  }

  protected resultText(): [string, string] {
    const { winner } = this;
    return winner
      ? [`${winner.name} 승리`, `${this.levelName} 난이도의 상대가 먼저 들어왔어요`]
      : ['승리!', `${this.levelName} 난이도의 상대보다 먼저 들어왔어요`];
  }

  protected gaveUpText(): [string, string] {
    return [`${this.winner!.name} 승리`, '내가 포기해서 상대가 이겼어요'];
  }
}
