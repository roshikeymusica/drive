import type * as THREE from 'three';
import { LOOK } from '../config/look';
import { DEG } from '../core/math';
import type { CarInput } from '../vehicle/physics';
import { Picker, type Choice, type PickStep } from '../ui/picker';
import { IDLE, MODES, type Frame, type ModeId, type Play } from './modes';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

/** 해를 바라보며 차 뒤에서 아주 천천히 좌우로 움직인다. 카메라는 늘 도로 위에 있어 나무에 가리지 않는다 */
export function sunsetShot(camera: THREE.PerspectiveCamera, { px, y, pz }: Frame, time: number): void {
  const yaw = (LOOK.sunAzimuth + 12 + Math.sin(time * 0.09) * 9) * DEG;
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

/** 메인 화면. 출발점에 세워 둔 차와 노을을 배경으로 모드를 고른다. */
export class Title implements Play {
  readonly id = 'title';
  readonly match = false;
  readonly drive = false;
  readonly engine = false;
  private readonly note = $('#title-note');
  private readonly picker = new Picker($('#title'));
  private readonly choices: Choice[];
  private time = 0;

  constructor(onStart: (mode: ModeId) => void) {
    this.choices = MODES.map((m) => ({
      name: m.name, about: m.about, tag: m.tag, blocked: !m.ready,
      run: () => { if (m.ready) onStart(m.id); else this.soon(m.id); },
    }));
  }

  /** 아직 없는 모드라고 알린다 */
  soon(mode: ModeId): void {
    this.note.textContent = `${MODES.find((m) => m.id === mode)!.name}는 아직 준비 중이에요`;
  }

  enter(): void {
    this.note.textContent = '';
    this.time = 0;
    document.body.dataset.screen = 'title';
    this.picker.show(this.choices);
  }

  leave(): void {
    this.picker.hide();
    delete document.body.dataset.screen;
  }

  pick(step: PickStep): void {
    this.picker.pick(step);
  }

  control(): CarInput {
    return IDLE;
  }

  update({ dt }: Frame): void {
    this.time += dt;
  }

  shoot(camera: THREE.PerspectiveCamera, f: Frame): number {
    sunsetShot(camera, f, this.time);
    return 1;
  }
}
