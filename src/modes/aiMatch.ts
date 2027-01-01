import { Match } from './match';

/** AI 와 겨루는 레이스. 상대 차는 5단계에서 더한다 */
export class AiMatch extends Match {
  readonly id = 'ai';
  protected readonly ranked = true;

  protected showReady(): void {
    this.ui.openReady('AI Match', '결승선까지 약 10km 를 달려요. R 로 복귀하면 1초 동안 시동이 꺼져요', this.readyChoices());
  }
}
