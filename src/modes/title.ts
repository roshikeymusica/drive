import type * as THREE from 'three';
import { LOOK } from '../config/look';
import { DEG } from '../core/math';
import { MODES, type Frame, type ModeId, type Play } from './modes';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const STEPS: Record<string, -1 | 1> = { ArrowUp: -1, KeyW: -1, ArrowDown: 1, KeyS: 1 };

/** 메인 화면. 출발점에 세워 둔 차와 노을을 배경으로 모드를 고른다. */
export class Title implements Play {
  readonly id = 'title';
  readonly drive = false;
  private readonly root = $('#title');
  private readonly note = $('#title-note');
  private readonly buttons: HTMLButtonElement[];
  private at = 0;
  private time = 0;

  constructor(private readonly onStart: (mode: ModeId) => void) {
    this.buttons = MODES.map((m, i) => {
      const b = document.createElement('button');
      const name = document.createElement('b');
      const about = document.createElement('span');
      b.type = 'button';
      name.textContent = m.name;
      about.textContent = m.about;
      b.append(name, about);
      if (!m.ready) {
        // disabled 로 하면 키보드로 지나갈 수도 없어서, 고를 수는 있게 두고 누르면 알려 준다
        b.setAttribute('aria-disabled', 'true');
        const soon = document.createElement('em');
        soon.textContent = '준비 중';
        name.append(soon);
      }
      b.addEventListener('click', () => { if (m.ready) this.onStart(m.id); else this.soon(m.id); });
      b.addEventListener('focus', () => { this.at = i; });
      // 마우스를 움직였을 때만 따라간다. 키보드로 고르는 중에 가만히 있는 마우스가 끼어들지 않는다
      b.addEventListener('pointermove', () => { if (this.at !== i) this.focus(i); });
      return b;
    });
    $('#title-modes').replaceChildren(...this.buttons);
    // 빈 곳을 눌러도 고르던 버튼에서 벗어나지 않는다
    this.root.addEventListener('pointerdown', (e) => {
      if (!(e.target as Element).closest('button')) {
        e.preventDefault();
        window.focus();
        this.focus(this.at);
      }
    });
    addEventListener('keydown', (e) => {
      const step = STEPS[e.code];
      if (this.root.hidden || !step || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      this.pick(step);
    });
  }

  /** 아직 없는 모드라고 알린다 */
  soon(mode: ModeId): void {
    this.note.textContent = `${MODES.find((m) => m.id === mode)!.name}는 아직 준비 중이에요`;
  }

  enter(): void {
    this.note.textContent = '';
    this.time = 0;
    this.root.hidden = false;
    document.body.dataset.screen = 'title';
    this.focus(0);
  }

  leave(): void {
    this.buttons[this.at]!.blur();
    this.root.hidden = true;
    delete document.body.dataset.screen;
  }

  private focus(i: number): void {
    this.at = i;
    this.buttons[i]!.focus();
  }

  pick(step: -1 | 1 | 'ok'): void {
    if (step === 'ok') this.buttons[this.at]!.click();
    else this.focus((this.at + step + this.buttons.length) % this.buttons.length);
  }

  update({ dt }: Frame): void {
    this.time += dt;
  }

  /** 해를 바라보며 차 뒤에서 아주 천천히 좌우로 움직인다. 카메라는 늘 도로 위에 있어 나무에 가리지 않는다 */
  shoot(camera: THREE.PerspectiveCamera, { px, y, pz }: Frame): void {
    const yaw = (LOOK.sunAzimuth + 12 + Math.sin(this.time * 0.09) * 9) * DEG;
    const sx = Math.sin(yaw);
    const sz = Math.cos(yaw);
    const dist = 6.6;
    camera.position.set(px - sx * dist, y + 1.35, pz - sz * dist);
    // 차의 왼쪽을 보면 차가 화면 오른쪽에 놓여 버튼과 겹치지 않는다
    const aside = 1.9 * Math.min(1, camera.aspect / 1.6);
    camera.lookAt(px + sz * aside, y + 1.25, pz - sx * aside);
    camera.fov = 50;
    camera.updateProjectionMatrix();
  }
}
