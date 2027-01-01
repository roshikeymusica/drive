const STEPS: Record<string, -1 | 1> = { ArrowUp: -1, KeyW: -1, ArrowLeft: -1, KeyA: -1, ArrowDown: 1, KeyS: 1, ArrowRight: 1, KeyD: 1 };

export interface Choice {
  name: string;
  about?: string;
  /** 이름 옆에 붙는 작은 표시 */
  tag?: string;
  /** 고를 수는 있지만 막혀 있다는 표시 */
  blocked?: boolean;
  /** 자주 쓰지 않는 것은 작게 */
  small?: boolean;
  run: () => void;
}

/** 키보드, 마우스, 게임패드로 고르는 버튼 목록 하나가 있는 화면 */
export class Picker {
  private buttons: HTMLButtonElement[] = [];
  private at = 0;

  constructor(private readonly root: HTMLElement) {
    // 빈 곳을 눌러도 고르던 버튼에서 벗어나지 않는다
    root.addEventListener('pointerdown', (e) => {
      if (!(e.target as Element).closest('button, input, label')) {
        e.preventDefault();
        window.focus();
        this.focus(this.at);
      }
    });
    addEventListener('keydown', (e) => {
      if (root.hidden) return;
      // 달리면서 누르고 있던 키나 앞 화면에서 누른 Enter 가 이어져 버튼을 누르지 않게 한다
      if (e.repeat) {
        if (e.code in STEPS || ['Enter', 'NumpadEnter', 'Space'].includes(e.code)) e.preventDefault();
        return;
      }
      const step = STEPS[e.code];
      if (!step || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      this.pick(step);
    });
  }

  get shown(): boolean {
    return !this.root.hidden;
  }

  /** 버튼을 새로 채우고 at 번째를 고른다 */
  show(choices: readonly Choice[], at = 0): void {
    this.at = 0;
    this.buttons = choices.map((c, i) => {
      const b = document.createElement('button');
      const name = document.createElement('b');
      b.type = 'button';
      b.classList.toggle('small', !!c.small);
      name.textContent = c.name;
      b.append(name);
      if (c.about) {
        const about = document.createElement('span');
        about.textContent = c.about;
        b.append(about);
      }
      if (c.tag) {
        const tag = document.createElement('em');
        tag.textContent = c.tag;
        name.append(tag);
      }
      // disabled 로 하면 키보드로 지나갈 수도 없어서, 고를 수는 있게 두고 누르면 알려 준다
      if (c.blocked) b.setAttribute('aria-disabled', 'true');
      b.addEventListener('click', c.run);
      b.addEventListener('focus', () => { this.at = i; });
      // 마우스를 움직였을 때만 따라간다. 키보드로 고르는 중에 가만히 있는 마우스가 끼어들지 않는다
      b.addEventListener('pointermove', () => { if (this.at !== i) this.focus(i); });
      return b;
    });
    this.root.querySelector('.picks')!.replaceChildren(...this.buttons);
    this.root.hidden = false;
    this.focus(at);
  }

  hide(): void {
    if (this.root.hidden) return;
    this.buttons[this.at]!.blur();
    this.root.hidden = true;
  }

  private focus(i: number): void {
    this.at = i;
    this.buttons[i]!.focus();
  }

  pick(step: -1 | 1 | 'ok'): void {
    if (step === 'ok') this.buttons[this.at]!.click();
    else this.focus((this.at + step + this.buttons.length) % this.buttons.length);
  }
}
