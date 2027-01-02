import type { ModeId } from '../modes/modes';
import { MAX_SEED, addressOf } from '../modes/route';

export function randomSeed(): string {
  // 시드를 고르는 것만은 진짜 무작위여야 한다. 맵 생성에는 쓰이지 않는다
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint32Array(6))].map((n) => letters[n % letters.length]).join('');
}

/** 친구에게 보내는 방 링크 */
export const roomLink = (mode: 'duel' | 'custom', code: string): string => shareLink(mode, '', code);

function shareLink(mode: ModeId, seed: string, room: string | null = null): string {
  // 확인용 한 파일짜리로 볼 때는 정식 주소로 링크를 만든다
  const url = new URL(import.meta.env.MODE === 'preview' ? 'https://roshikey.com/drive/' : location.href);
  url.search = '';
  url.hash = '';
  return addressOf(url.href, { mode, seed, room });
}

/** 시드 입력, 랜덤 시드, 링크 복사. 달리는 동안에는 주소도 지금 모드와 시드에 맞춘다. */
export class SeedBar {
  private readonly input = document.querySelector<HTMLInputElement>('#seed-input')!;
  private readonly copy = document.querySelector<HTMLButtonElement>('#seed-copy')!;
  private seed = '';
  private mode: ModeId | null = null;
  private room: string | null = null;

  constructor(private readonly onChange: (seed: string) => void) {
    document.querySelector('#seed')!.addEventListener('submit', (e) => {
      e.preventDefault();
      const next = this.input.value.trim();
      this.input.blur();
      if (next && next !== this.seed) this.set(next);
      else this.input.value = this.seed;
    });
    const random = document.querySelector<HTMLButtonElement>('#seed-random')!;
    random.addEventListener('click', () => {
      random.blur();
      this.set(randomSeed());
    });
    this.copy.addEventListener('click', async () => {
      this.copy.blur();
      let text = '복사했어요';
      try {
        await navigator.clipboard.writeText(shareLink(this.mode ?? 'free', this.seed));
      } catch {
        text = '복사가 막혀 있어요';
      }
      this.copy.textContent = text;
      setTimeout(() => { this.copy.textContent = '링크 복사'; }, 1500);
    });
  }

  /** 같은 맵을 처음 상태로 다시 깐다 */
  again(): void {
    this.set(this.seed);
  }

  set(seed: string): void {
    this.seed = this.input.value = seed.slice(0, MAX_SEED);
    if (this.mode) this.showAddress(this.mode);
    this.onChange(this.seed);
  }

  /** 주소를 지금 화면에 맞춘다. 메인 화면(null)에서는 시드를 적지 않아 새로고침해도 메인에 남는다 */
  showAddress(mode: ModeId | null, room: string | null = this.room): void {
    this.mode = mode;
    this.room = mode && room;
    try {
      history.replaceState(null, '', addressOf(location.href, mode && { mode, seed: this.seed, room: this.room }));
    } catch { /* 주소를 못 바꾸는 곳에서도 게임은 된다 */ }
  }
}
