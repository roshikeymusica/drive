import type { PadStep } from '../core/input';
import { QUALITY, type QualityName } from '../render/quality';
import { PadFocus } from './padFocus';
import { presetToggles, saveSettings, type Settings } from './settings';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

interface Handlers {
  onGraphics: () => void;
  onSound: () => void;
  onRecover: () => void;
  onTuning: () => void;
  onGiveUp: () => void;
  onMain: () => void;
  /** 메뉴를 열어도 게임이 멈추지 않는지 */
  isLive: () => boolean;
}

/** Esc 메뉴. 열려 있는 동안 차는 멈춰 있고 바다와 풀만 움직인다. */
export class Menu {
  private readonly dialog = $<HTMLDialogElement>('#menu');
  private readonly focus = new PadFocus(this.dialog);

  constructor(private readonly settings: Settings, private readonly on: Handlers) {
    const close = () => this.dialog.close();
    $('#menu-open').addEventListener('click', () => this.open());
    $('#menu-resume').addEventListener('click', close);
    $('#menu-recover').addEventListener('click', () => { close(); on.onRecover(); });
    $('#menu-tuning').addEventListener('click', () => { close(); on.onTuning(); });
    this.dialog.addEventListener('click', (e) => {
      if (e.target === this.dialog) close(); // 바깥을 누르면 닫기
    });
    this.dialog.addEventListener('close', () => {
      // 닫으면서 준비 화면이나 결과 화면이 떴으면 거기 준 포커스는 둔다
      const at = document.activeElement as HTMLElement | null;
      if (!at?.closest('.picks')) at?.blur();
    });

    const preset = $<HTMLSelectElement>('#set-quality');
    preset.replaceChildren(...Object.entries(QUALITY).map(([value, q]) => new Option(q.label, value)));
    preset.addEventListener('change', () => {
      const quality = preset.value as QualityName;
      Object.assign(settings, { quality }, presetToggles(quality));
      this.changed('graphics');
    });
    for (const key of ['shadows', 'ssao', 'motionBlur'] as const) {
      const box = $<HTMLInputElement>(`#set-${key}`);
      box.addEventListener('change', () => { settings[key] = box.checked; this.changed('graphics'); });
    }
    for (const key of ['volume', 'engine', 'ambience', 'shake'] as const) {
      const bar = $<HTMLInputElement>(`#set-${key}`);
      bar.addEventListener('input', () => { settings[key] = Number(bar.value) / 100; this.changed('sound'); });
    }
    $('#menu-giveup').addEventListener('click', () => { close(); on.onGiveUp(); });
    // 닫힌 뒤에 부른다. 먼저 부르면 메인 화면 버튼에 준 포커스를 위의 blur 가 지운다
    $('#menu-main').addEventListener('click', () => {
      this.dialog.addEventListener('close', () => on.onMain(), { once: true });
      close();
    });
    this.refresh();
  }

  private changed(what: 'graphics' | 'sound'): void {
    saveSettings(this.settings);
    this.refresh();
    if (what === 'graphics') this.on.onGraphics();
    else this.on.onSound();
  }

  private refresh(): void {
    const s = this.settings;
    $<HTMLSelectElement>('#set-quality').value = s.quality;
    for (const key of ['shadows', 'ssao', 'motionBlur'] as const) $<HTMLInputElement>(`#set-${key}`).checked = s[key];
    for (const key of ['volume', 'engine', 'ambience', 'shake'] as const) {
      const v = Math.round(s[key] * 100);
      $<HTMLInputElement>(`#set-${key}`).value = String(v);
      $(`#set-${key}-value`).textContent = `${v}%`;
    }
  }

  get isOpen(): boolean {
    return this.dialog.open;
  }

  /** pad 면 게임패드로 연 것이라 지금 고른 버튼을 눈에 띄게 한다 */
  open(pad = false): void {
    if (this.dialog.open) return;
    const live = this.on.isLive();
    this.dialog.classList.toggle('live', live); // 친구와 달리는 중에는 맵을 바꿀 수 없다
    $('#menu-title').textContent = live ? '메뉴 (게임은 계속돼요)' : '잠시 멈춤';
    this.dialog.classList.remove('pad');
    this.dialog.showModal();
    if (pad) this.focus.open($('#menu-resume'));
  }

  pick(step: PadStep): void {
    if (step === 'back') this.close();
    else this.focus.step(step);
  }

  close(): void {
    this.dialog.close();
  }

  toggle(pad = false): void {
    if (this.dialog.open) this.close();
    else this.open(pad);
  }
}
