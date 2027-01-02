export type PickStep = -1 | 1 | 'left' | 'right' | 'ok';
const STEPS: Record<string, PickStep> = { ArrowUp: -1, KeyW: -1, ArrowLeft: 'left', KeyA: 'left', ArrowDown: 1, KeyS: 1, ArrowRight: 'right', KeyD: 'right' };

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

/** 버튼 목록 위에 놓는 설정 한 줄. 왼쪽, 오른쪽으로 바꾸거나 직접 적는다 */
export interface Option {
  name: string;
  value: string;
  note?: string;
  /** 지금은 쓰이지 않는 설정 */
  off?: boolean;
  step?: (by: -1 | 1) => void;
  /** 직접 적는 칸. Enter 를 누르거나 적용 버튼을 누르면 apply 를 부른다 */
  edit?: {
    max: number; hint?: string; unit?: string; numeric?: boolean; apply: (text: string) => void;
    /** Enter 나 적용 버튼으로 끝냈을 때 이어서 하는 일 */
    enter?: () => void;
  };
  extra?: { name: string; run: () => void };
}

/** 글자를 적고 있는지 */
export const typing = () => document.activeElement instanceof HTMLInputElement && document.activeElement.type === 'text';

/** 키보드, 마우스, 게임패드로 고르는 버튼 목록 하나가 있는 화면 */
export class Picker {
  /** 위에서부터 차례로 고를 수 있는 것. 설정이 먼저고 버튼이 나중이다 */
  private items: HTMLElement[] = [];
  /** items 와 같은 번호의 것이 왼쪽, 오른쪽에 하는 일 */
  private changes: (Option['step'] | undefined)[] = [];
  private at = 0;
  /** 아래쪽 버튼들과 그 내용 */
  private buttons: HTMLButtonElement[] = [];
  private choices: readonly Choice[] = [];
  private first = 0;

  constructor(private readonly root: HTMLElement) {
    // 빈 곳을 눌러도 고르던 버튼에서 벗어나지 않는다
    root.addEventListener('pointerdown', (e) => {
      if (!(e.target as Element).closest('button, input, label, .option')) {
        e.preventDefault();
        window.focus();
        this.focus(this.at);
      }
    });
    addEventListener('keydown', (e) => {
      if (root.hidden) return;
      // 달리면서 누르고 있던 키나 앞 화면에서 누른 Enter 가 이어져 버튼을 누르지 않게 한다
      const step = STEPS[e.code];
      // 값은 누르고 있으면 계속 바뀐다
      if (e.repeat && !((step === 'left' || step === 'right') && this.changes[this.at])) {
        if (e.code in STEPS || ['Enter', 'NumpadEnter', 'Space'].includes(e.code)) e.preventDefault();
        return;
      }
      if (!step || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      this.pick(step);
    });
  }

  get shown(): boolean {
    return !this.root.hidden;
  }

  /** 버튼을 새로 채우고 at 번째 버튼을 고른다. null 이면 고르던 것을 그대로 고른다(처음이면 첫 버튼) */
  show(choices: readonly Choice[], at: number | null = 0, options: readonly Option[] = []): void {
    const kept = this.shown && at === null ? this.at : null;
    this.items = [];
    this.changes = [];
    this.at = 0;
    const box = this.root.querySelector('.options');
    box?.replaceChildren(...options.map((o) => this.row(o)));
    const first = this.items.length;
    // 적던 칸에서 나오면서 화면이 새로 그려져도 누르고 있던 버튼은 그대로 눌려야 한다. 내용이 같으면 버튼을 바꾸지 않는다
    const same = this.shown && first > 0 && this.first === first && JSON.stringify(choices) === JSON.stringify(this.choices);
    this.choices = choices;
    this.first = first;
    if (!same) this.buttons = choices.map((c, n) => {
      const i = first + n;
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
      b.addEventListener('click', () => this.choices[n]!.run());
      b.addEventListener('focus', () => { this.at = i; });
      // 마우스를 움직였을 때만 따라간다. 키보드로 고르는 중에 가만히 있는 마우스가 끼어들지 않는다
      b.addEventListener('pointermove', () => { if (this.at !== i && !typing()) this.focus(i); });
      return b;
    });
    this.items.push(...this.buttons);
    if (!same) this.root.querySelector('.picks')!.replaceChildren(...this.buttons);
    this.root.hidden = false;
    this.focus(Math.min(kept ?? first + (at ?? 0), this.items.length - 1));
  }

  hide(): void {
    if (this.root.hidden) return;
    (document.activeElement as HTMLElement | null)?.blur();
    this.root.hidden = true;
  }

  private focus(i: number): void {
    this.at = i;
    this.items[i]!.focus();
  }

  pick(step: PickStep): void {
    const change = this.changes[this.at];
    if (step === 'ok') this.items[this.at]!.click();
    else if (change && (step === 'left' || step === 'right')) change(step === 'left' ? -1 : 1);
    else this.focus((this.at + (step === 'left' ? -1 : step === 'right' ? 1 : step) + this.items.length) % this.items.length);
  }

  /** 고를 수 있는 것을 하나 더한다 */
  private add(el: HTMLElement, change?: Option['step']): void {
    const i = this.items.push(el) - 1;
    this.changes[i] = change;
    el.addEventListener('focus', () => { this.at = i; });
    el.addEventListener('pointermove', () => { if (this.at !== i && !typing()) this.focus(i); });
  }

  private row({ name, value, note, off, step, edit, extra }: Option): HTMLElement {
    const row = document.createElement('div');
    row.className = 'option';
    row.classList.toggle('off', !!off);
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', parent: HTMLElement = row) => {
      const e = document.createElement(tag);
      e.textContent = text;
      parent.append(e);
      return e;
    };
    const button = (text: string, label: string, run: () => void, parent: HTMLElement) => {
      const b = el('button', text, parent);
      b.type = 'button';
      b.tabIndex = -1;
      b.setAttribute('aria-label', label);
      b.addEventListener('pointerdown', (e) => e.preventDefault()); // 적던 칸에서 벗어나지 않는다
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        // 적던 것이 있으면 먼저 적용한다. 적용 버튼은 스스로 한다
        if (!b.classList.contains('apply') && typing()) (document.activeElement as HTMLElement).blur();
        run();
      });
      return b;
    };
    // 줄 전체가 고를 수 있는 것 하나다. 작은 버튼들은 마우스와 터치로만 누른다
    const main = el('div');
    main.className = 'main';
    main.tabIndex = 0;
    main.setAttribute('role', step ? 'spinbutton' : 'button');
    main.setAttribute('aria-label', name);
    main.setAttribute('aria-valuetext', value || edit?.hint || '');
    el('span', name, main);
    const set = el('div', '', main);
    if (step) button('‹', `${name} 이전`, () => step(-1), set);
    let open = () => step?.(1);
    if (edit) open = this.editor(name, value, edit, main, set, button);
    else el('b', value, set);
    if (step) button('›', `${name} 다음`, () => step(1), set);
    main.addEventListener('click', (e) => { if (!(e.target as Element).closest('input, button')) open(); });
    main.addEventListener('keydown', (e) => {
      if (e.target !== main || e.repeat || !['Enter', 'NumpadEnter', 'Space'].includes(e.code)) return;
      e.preventDefault();
      open();
    });
    this.add(main, step);
    if (extra) {
      const b = el('button', extra.name);
      b.type = 'button';
      b.setAttribute('aria-label', `${name} ${extra.name}`);
      b.addEventListener('click', extra.run);
      this.add(b);
    }
    el('small', note);
    return row;
  }

  /** 직접 적는 칸. 여는 함수를 돌려준다 */
  private editor(
    name: string, value: string, { max, hint, unit, numeric, apply, enter }: NonNullable<Option['edit']>, main: HTMLElement, set: HTMLElement,
    button: (text: string, label: string, run: () => void, parent: HTMLElement) => HTMLButtonElement,
  ): () => void {
    const input = document.createElement('input');
    input.type = 'text';
    input.value = value;
    input.maxLength = max;
    input.tabIndex = -1;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = hint ?? '';
    input.inputMode = numeric ? 'numeric' : 'text';
    input.enterKeyHint = 'done';
    input.setAttribute('aria-label', name);
    set.append(input);
    if (unit) set.append(Object.assign(document.createElement('i'), { textContent: unit }));
    let done = false;
    /** empty 면 빈 칸도 적용한다 */
    const commit = (empty: boolean) => {
      if (done) return;
      const text = input.value.trim();
      if (text === value || (!text && !empty)) {
        input.value = value;
        return;
      }
      done = true;
      apply(text);
      // 화면이 새로 그려지지 않았으면 이 칸을 이어서 쓴다
      if (input.isConnected) {
        done = false;
        value = text;
      }
    };
    const finish = () => {
      commit(true);
      if (input.isConnected) main.focus();
      enter?.();
    };
    const go = button('적용', `${name} 적용`, finish, set);
    go.className = 'apply';
    input.addEventListener('focus', () => main.classList.add('editing'));
    input.addEventListener('blur', () => {
      main.classList.remove('editing');
      if (!done && input.isConnected) commit(false);
    });
    // 적는 동안에는 게임 키와 고르기 키가 먹지 않는다
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.key === 'Enter') {
        e.preventDefault();
        finish();
      } else if (e.code === 'Escape') {
        input.value = value;
        main.focus();
      } else if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
        e.preventDefault();
        main.focus();
        if (main.isConnected) this.pick(e.code === 'ArrowUp' ? -1 : 1);
      }
    });
    return () => {
      input.focus();
      input.select();
    };
  }
}
