import { isTyping } from '../core/input';
import { clamp } from '../core/math';
import type { CarInput } from '../vehicle/physics';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const REACH = 64; // 엄지를 이만큼(px) 밀면 핸들이 끝까지 꺾인다

/** 엄지를 처음 댄 곳에서 오른쪽으로 dx 만큼 밀었을 때의 핸들. 왼쪽이 +1 이고, 가운데 근처는 부드럽다 */
export function steerOf(dx: number): number {
  const k = clamp((Math.abs(dx) - 4) / (REACH - 4), 0, 1);
  return k === 0 ? 0 : -Math.sign(dx) * k ** 1.3;
}

/** 끝까지 밀고도 더 밀면 기준점이 따라와서, 방향을 바꾸면 바로 듣는다 */
export const anchorOf = (from: number, x: number): number => clamp(from, x - REACH, x + REACH);

/**
 * 휴대폰과 태블릿의 조작. 왼손 엄지를 좌우로 밀어 핸들을 꺾고, 오른손으로 버튼을 누른다.
 * 브레이크를 누르지 않는 동안에는 저절로 가속한다. 차에 들어가는 입력은 키보드, 게임패드와 같다.
 */
export class TouchControls {
  onReset: () => void = () => {};
  private readonly knob = $('#touch-knob');
  private finger: number | null = null;
  private from = 0;
  private steer = 0;
  private readonly held = new Set<string>();
  private boostTap = false;
  private readonly buttons = [...document.querySelectorAll<HTMLElement>('#touch [data-hold]')];

  constructor() {
    this.active = matchMedia('(hover: none) and (pointer: coarse)').matches;
    // 마지막으로 쓴 것에 맞춘다. 게임패드는 Input 이 알려 준다
    addEventListener('pointerdown', (e) => { this.active = e.pointerType !== 'mouse'; }, { capture: true });
    addEventListener('pointermove', (e) => {
      // 화면이 바뀌기만 해도 오는, 실제로 움직이지 않은 신호는 거른다
      if (e.pointerType === 'mouse' && (e.movementX || e.movementY)) this.active = false;
    }, { capture: true });
    addEventListener('keydown', (e) => {
      // 글자를 적을 때 뜨는 화면 키보드와 휴대폰의 음량 버튼은 키보드로 치지 않는다
      if (e.code && !/Volume/.test(e.code) && !isTyping(e.target)) this.active = false;
    }, { capture: true });
    addEventListener('blur', () => this.release());
    $('#touch').addEventListener('contextmenu', (e) => e.preventDefault());
    $('#touch-reset').addEventListener('click', () => this.onReset());

    const zone = $('#touch-steer');
    zone.addEventListener('pointerdown', (e) => {
      if (this.finger !== null) return;
      this.finger = e.pointerId;
      this.from = e.clientX;
      zone.setPointerCapture(e.pointerId);
    });
    zone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.finger) return;
      this.from = anchorOf(this.from, e.clientX);
      this.turn(steerOf(e.clientX - this.from), e.clientX - this.from);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      zone.addEventListener(type, (e) => {
        if (e.pointerId !== this.finger) return;
        this.finger = null;
        this.turn(0, 0);
      });
    }

    for (const b of this.buttons) {
      const name = b.dataset.hold!;
      const set = (on: boolean) => {
        b.classList.toggle('on', on);
        if (on) this.held.add(name);
        else this.held.delete(name);
      };
      b.addEventListener('pointerdown', (e) => {
        b.setPointerCapture(e.pointerId);
        set(true);
        if (name === 'boost') this.boostTap = true;
      });
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) b.addEventListener(type, () => set(false));
    }
  }

  /** 터치로 조작하는 중인지. 키보드, 마우스, 게임패드를 쓰면 꺼지고, 화면을 만지면 다시 켜진다 */
  get active(): boolean {
    return document.body.dataset.touch !== undefined;
  }
  set active(on: boolean) {
    if (on === this.active) return;
    if (on) document.body.dataset.touch = '';
    else {
      delete document.body.dataset.touch;
      this.release();
    }
  }

  release(): void {
    this.finger = null;
    this.held.clear();
    this.boostTap = false;
    this.turn(0, 0);
    for (const b of this.buttons) b.classList.remove('on');
  }

  read(): CarInput | null {
    if (!this.active) return null;
    const brake = this.held.has('brake') ? 1 : 0;
    const boost = this.held.has('boost') || this.boostTap;
    this.boostTap = false;
    return { throttle: 1 - brake, brake, steer: this.steer, handbrake: this.held.has('drift'), boost };
  }

  private turn(steer: number, dx: number): void {
    this.steer = steer;
    this.knob.style.transform = `translateX(${dx}px)`;
  }
}
