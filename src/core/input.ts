import type { CarInput } from '../vehicle/physics';
import { clamp } from './math';

const DRIVE_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyR',
]);

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.matches('input[type=text], input[type=number], textarea') || t.isContentEditable);

/** 키보드와 게임패드를 하나의 운전 입력으로 합친다. */
export class Input {
  private readonly keys = new Set<string>();
  private padReset = false;
  private padMenu = false;
  private padPick: -1 | 1 | 'ok' | null = null;
  /** 메뉴가 열려 있으면 운전 키를 받지 않는다 */
  enabled = true;
  onMenu: () => void = () => {};
  /** 게임패드로 버튼 고르기: 위, 아래, 결정 */
  onPick: (step: -1 | 1 | 'ok') => void = () => {};
  onReset: () => void = () => {};
  onTogglePanel: () => void = () => {};

  constructor() {
    // e.code 는 키의 위치라서 한글 입력 상태에서도 똑같이 동작한다.
    addEventListener('keydown', (e) => {
      if (!this.enabled || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (DRIVE_KEYS.has(e.code)) {
        e.preventDefault();
        this.keys.add(e.code);
      }
      if (e.repeat) return;
      if (e.code === 'Escape') {
        e.preventDefault(); // 지금 여는 메뉴가 같은 키에 바로 닫히지 않게
        this.keys.clear();
        this.onMenu();
      }
      if (e.code === 'KeyR') this.onReset();
      if (e.code === 'Backquote') this.onTogglePanel();
    });
    addEventListener('keyup', (e) => {
      if (this.keys.delete(e.code)) e.preventDefault();
    });
    // 창을 벗어나면 키를 뗀 걸 알 수 없으니 전부 뗀 것으로 친다.
    addEventListener('blur', () => this.keys.clear());
  }

  read(): CarInput {
    const down = (...codes: string[]) => codes.some((c) => this.keys.has(c));
    let throttle = down('KeyW', 'ArrowUp') ? 1 : 0;
    let brake = down('KeyS', 'ArrowDown') ? 1 : 0;
    let steer = (down('KeyA', 'ArrowLeft') ? 1 : 0) - (down('KeyD', 'ArrowRight') ? 1 : 0);
    let handbrake = down('Space');

    const pad = this.gamepad();
    if (pad) {
      const menu = !!pad.buttons[9]?.pressed; // Start
      if (menu && !this.padMenu) this.onMenu();
      this.padMenu = menu;
      throttle = Math.max(throttle, pad.buttons[7]?.value ?? 0); // RT
      brake = Math.max(brake, pad.buttons[6]?.value ?? 0); // LT
      handbrake ||= !!(pad.buttons[0]?.pressed || pad.buttons[5]?.pressed); // A, RB
      const raw = pad.axes[0] ?? 0;
      const mag = clamp((Math.abs(raw) - 0.12) / 0.83, 0, 1);
      if (steer === 0) steer = -Math.sign(raw) * mag ** 1.4;
      const reset = !!pad.buttons[3]?.pressed; // Y
      if (reset && !this.padReset && this.enabled) this.onReset();
      this.padReset = reset;
      const tilt = pad.axes[1] ?? 0;
      const pick = pad.buttons[0]?.pressed || menu ? 'ok'
        : pad.buttons[12]?.pressed || tilt < -0.6 ? -1
        : pad.buttons[13]?.pressed || tilt > 0.6 ? 1 : null;
      if (pick && pick !== this.padPick) this.onPick(pick);
      this.padPick = pick;
    }
    return { throttle, brake, steer, handbrake };
  }

  private gamepad(): Gamepad | null {
    try {
      const pads = [...navigator.getGamepads()].filter((p): p is Gamepad => !!p?.connected);
      return pads.find((p) => p.mapping === 'standard') ?? null;
    } catch {
      return null; // 게임패드를 막아 둔 페이지 안에서 열린 경우
    }
  }
}
