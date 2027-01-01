import type { PadStep } from '../core/input';

const ITEMS = 'button, select, input:not([type=text])';
const fire = (el: HTMLElement, type: string) => el.dispatchEvent(new Event(type, { bubbles: true }));

/** 게임패드로 창 안의 버튼과 설정을 고른다. 화면에 놓인 자리를 보고 가까운 쪽으로 옮겨 간다 */
export class PadFocus {
  private last: HTMLElement | null = null;

  constructor(private readonly root: HTMLElement) {
    // 마우스를 쓰기 시작하면 강조 테두리를 지운다
    root.addEventListener('pointermove', () => root.classList.remove('pad'));
  }

  /** 창이 열렸을 때. first 부터 고른다 */
  open(first: HTMLElement): void {
    this.root.classList.add('pad');
    this.focus(first);
  }

  private focus(el: HTMLElement): void {
    this.last = el;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: 'nearest' });
  }

  step(step: PadStep): void {
    const items = [...this.root.querySelectorAll<HTMLElement>(ITEMS)].filter((el) => el.getClientRects().length > 0);
    const active = document.activeElement as HTMLElement;
    const at = items.includes(active) ? active : this.last && items.includes(this.last) ? this.last : null;
    if (!this.root.classList.contains('pad') || !at) {
      // 처음 누른 것은 지금 어디를 고르고 있는지 보여 주기만 한다
      this.open(at ?? items[0]!);
      return;
    }
    if (at !== active) this.focus(at);
    if (step === 'ok') this.press(at);
    else if ((step === 'left' || step === 'right') && this.change(at, step === 'left' ? -1 : 1)) return;
    else this.move(items, at, step);
  }

  private press(el: HTMLElement): void {
    // 목록은 창을 펼칠 수 없으니 다음 값으로 넘긴다
    if (el instanceof HTMLSelectElement) this.change(el, el.selectedIndex === el.length - 1 ? 1 - el.length : 1);
    else el.click();
  }

  /** 막대와 목록은 왼쪽, 오른쪽으로 값을 바꾼다 */
  private change(el: HTMLElement, by: number): boolean {
    if (el instanceof HTMLSelectElement) {
      const next = Math.min(el.length - 1, Math.max(0, el.selectedIndex + by));
      if (next !== el.selectedIndex) {
        el.selectedIndex = next;
        fire(el, 'change');
      }
      return true;
    }
    if (el instanceof HTMLInputElement && el.type === 'range') {
      el.stepUp(by);
      fire(el, 'input');
      return true;
    }
    return false;
  }

  private move(items: HTMLElement[], at: HTMLElement, step: PadStep): void {
    const a = at.getBoundingClientRect();
    const sideways = step === 'left' || step === 'right';
    const sign = step === 'left' || step === -1 ? -1 : 1;
    let best: HTMLElement | null = null;
    let least = Infinity;
    for (const el of items) {
      const b = el.getBoundingClientRect();
      const dx = (b.left + b.right - a.left - a.right) / 2;
      const dy = (b.top + b.bottom - a.top - a.bottom) / 2;
      const along = (sideways ? dx : dy) * sign;
      if (along < 8) continue;
      // 옆으로는 같은 줄에 있는 것만
      if (sideways && Math.abs(dy) > 14) continue;
      const score = along + Math.abs(sideways ? dy : dx) * 0.5;
      if (score < least) {
        least = score;
        best = el;
      }
    }
    if (best) this.focus(best);
    // 더 고를 것이 없으면 나머지 내용을 볼 수 있게 창을 굴린다
    else if (!sideways) this.root.scrollBy({ top: sign * 120 });
  }
}
