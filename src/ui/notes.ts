const STAY = 4500; // 떠 있는 시간 (ms)
const MOST = 4;

/** 왼쪽 위에 짧게 떴다 사라지는 알림. 이름은 남이 적은 것이라 글자로만 넣는다 */
export class Notes {
  private readonly box = document.querySelector<HTMLElement>('#notes')!;
  private readonly timers = new WeakMap<HTMLElement, number>();

  /** key 가 같은 알림이 떠 있으면 새로 쌓지 않고 글자만 바꾼다 */
  show(text: string, key = ''): void {
    let p = key ? [...this.box.children].find((e): e is HTMLElement => (e as HTMLElement).dataset.key === key) : undefined;
    if (!p) {
      p = document.createElement('p');
      if (key) p.dataset.key = key;
      this.box.append(p);
      while (this.box.children.length > MOST) this.box.firstElementChild!.remove();
    }
    p.textContent = text;
    const el = p;
    clearTimeout(this.timers.get(el));
    this.timers.set(el, window.setTimeout(() => el.remove(), STAY));
  }

  clear(): void {
    this.box.replaceChildren();
  }
}
