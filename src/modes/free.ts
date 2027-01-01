import type { CarInput } from '../vehicle/physics';
import type { Frame, Play } from './modes';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const LEARNED = 500; // 이만큼 달리면 조작 안내를 지운다 (m)

/** 상대도 끝도 없이 달리는 모드 */
export class Free implements Play {
  readonly id = 'free';
  readonly match = false;
  readonly drive = true;
  readonly engine = true;
  private readonly help = $('#help');
  private readonly menuButton = $('#menu-open');
  private driven = 0;
  private mouseIdle = 0;

  constructor() {
    addEventListener('pointermove', () => { this.mouseIdle = 0; });
  }

  enter(): void {
    this.driven = this.mouseIdle = 0;
    this.help.classList.remove('off');
    this.menuButton.classList.remove('off');
  }

  leave(): void {}

  control(keys: CarInput): CarInput {
    return keys;
  }

  update({ speed, dt }: Frame): void {
    this.driven += speed * dt;
    this.mouseIdle += dt;
    const learned = this.driven > LEARNED;
    if (learned) this.help.classList.add('off');
    this.menuButton.classList.toggle('off', this.mouseIdle > 2.5 && learned);
  }
}
