import type { TouchControls } from '../ui/touch';
import type { CarInput } from '../vehicle/physics';
import { clamp } from './math';

const DRIVE_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyR', 'ShiftLeft', 'ShiftRight',
]);

export const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.matches('input[type=text], input[type=number], textarea') || t.isContentEditable);

/** 게임패드로 고르기: 위(-1), 아래(1), 왼쪽, 오른쪽, 결정(A), 뒤로(B) */
export type PadStep = -1 | 1 | 'left' | 'right' | 'ok' | 'back';
// 방향을 누르고 있으면 잠시 뒤부터 이어서 움직인다 (ms)
const REPEAT_AFTER = 420;
const REPEAT_EVERY = 110;

/** 키보드, 게임패드, 터치를 하나의 운전 입력으로 합친다. */
export class Input {
  private readonly keys = new Set<string>();
  private padReset = false;
  /** 화면을 그리는 사이에 짧게 눌렀다 뗀 부스트 키도 놓치지 않는다 */
  private boostTap = false;
  private padMenu = false;
  private padDown = 0;
  private padPick: PadStep | null = null;
  private repeatAt = 0;
  /** 버튼을 고르느라 누른 A 는 뗄 때까지 드리프트로 치지 않는다 */
  private padUsed = false;
  /** 메뉴가 열려 있으면 운전 키를 받지 않는다 */
  enabled = true;
  /** pad 는 게임패드로 눌렀는지. 메뉴를 열거나 닫았으면 true */
  onMenu: (pad: boolean) => boolean = () => false;
  /** 게임패드로 버튼 고르기. 고르는 화면이 떠 있었으면 true */
  onPick: (step: PadStep) => boolean = () => false;
  /** 게임패드의 아무 버튼이나 새로 눌렀을 때 */
  onPadPress: () => void = () => {};
  onReset: () => void = () => {};
  onTogglePanel: () => void = () => {};

  constructor(private readonly touch: TouchControls) {
    touch.onReset = () => { if (this.enabled) this.onReset(); };
    // e.code 는 키의 위치라서 한글 입력 상태에서도 똑같이 동작한다.
    addEventListener('keydown', (e) => {
      if (!this.enabled || isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (DRIVE_KEYS.has(e.code)) {
        e.preventDefault();
        this.keys.add(e.code);
      }
      if (e.repeat) return;
      if (e.code.startsWith('Shift')) this.boostTap = true;
      if (e.code === 'Escape') {
        e.preventDefault(); // 지금 여는 메뉴가 같은 키에 바로 닫히지 않게
        this.keys.clear();
        this.onMenu(false);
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
    let boost = down('ShiftLeft', 'ShiftRight') || this.boostTap;
    this.boostTap = false;

    if (!this.enabled) this.touch.release();
    const touch = this.touch.read();
    if (touch) {
      throttle = Math.max(throttle, touch.throttle);
      brake = Math.max(brake, touch.brake);
      if (steer === 0) steer = touch.steer;
      handbrake ||= touch.handbrake;
      boost ||= !!touch.boost;
    }

    const pad = this.gamepad();
    if (pad) {
      const count = pad.buttons.filter((b) => b.value > 0.5).length;
      if (count > this.padDown) {
        this.touch.active = false;
        this.onPadPress();
      }
      this.padDown = count;
      if (pad.axes.some((a) => Math.abs(a) > 0.5)) this.touch.active = false;
      const menu = !!pad.buttons[9]?.pressed; // Start
      // 메뉴가 없는 화면에서는 Start 도 결정 버튼이다
      if (menu && !this.padMenu && !this.onMenu(true)) this.onPick('ok');
      this.padMenu = menu;
      throttle = Math.max(throttle, pad.buttons[7]?.value ?? 0); // RT
      brake = Math.max(brake, pad.buttons[6]?.value ?? 0); // LT
      handbrake ||= !!((pad.buttons[0]?.pressed && !this.padUsed) || pad.buttons[5]?.pressed); // A, RB
      boost ||= !!pad.buttons[2]?.pressed; // X
      const raw = pad.axes[0] ?? 0;
      const mag = clamp((Math.abs(raw) - 0.12) / 0.83, 0, 1);
      if (steer === 0) steer = -Math.sign(raw) * mag ** 1.4;
      const reset = !!pad.buttons[3]?.pressed; // Y
      if (reset && !this.padReset && this.enabled) this.onReset();
      this.padReset = reset;
      if (!pad.buttons[0]?.pressed) this.padUsed = false;
      const pick = padStep(pad);
      const now = performance.now();
      const fresh = pick !== this.padPick;
      if (pick && (fresh || (pick !== 'ok' && pick !== 'back' && now > this.repeatAt))) {
        this.repeatAt = now + (fresh ? REPEAT_AFTER : REPEAT_EVERY);
        if (this.onPick(pick) && pick === 'ok') this.padUsed = true;
      }
      this.padPick = pick;
    }
    return { throttle, brake, steer, handbrake, boost };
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

function padStep(pad: Gamepad): PadStep | null {
  const on = (i: number) => !!pad.buttons[i]?.pressed;
  if (on(0)) return 'ok';
  if (on(1)) return 'back';
  if (on(12)) return -1;
  if (on(13)) return 1;
  if (on(14)) return 'left';
  if (on(15)) return 'right';
  const x = pad.axes[0] ?? 0;
  const y = pad.axes[1] ?? 0;
  if (Math.max(Math.abs(x), Math.abs(y)) < 0.6) return null;
  if (Math.abs(y) >= Math.abs(x)) return y < 0 ? -1 : 1;
  return x < 0 ? 'left' : 'right';
}
