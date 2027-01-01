import type * as THREE from 'three';
import type { Shot } from '../audio/sound';
import { Picker } from '../ui/picker';
import type { CarInput, CarState } from '../vehicle/physics';
import type { Course, Pose } from '../world/gen/course';
import type { Frame, Play } from './modes';
import { Race, formatTime } from './race';
import { sunsetShot } from './title';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const RESULT_DELAY = 1.2; // 통과하고 나서 결과가 뜰 때까지 (초)
const GO = 0.9; // "출발!" 이 떠 있는 시간

interface Handlers {
  /** 맵을 다시 깐다. fresh 면 새 시드로 */
  onMap: (fresh: boolean) => void;
  onMain: () => void;
  onSound: (shot: Shot) => void;
}

/** 준비 화면 → 카운트다운 → 레이스 → 결과. AI 는 5단계에서 더한다 */
export class AiMatch implements Play {
  readonly id = 'ai';
  readonly match = true;
  private race: Race | null = null;
  private readonly ready: Picker;
  private readonly result: Picker;
  private readonly hud = $('#race');
  private readonly rank = $('#rank');
  private readonly rankNow = $('#rank b');
  private readonly rankAll = $('#rank span');
  private readonly left = $('#race-left');
  private readonly clock = $('#race-time');
  private readonly count = $('#count');
  private readonly notice = $('#race-notice');
  private readonly help = $('#help');
  private readonly menuButton = $('#menu-open');
  /** 다음 맵에서는 준비 화면 없이 바로 카운트다운 */
  private again = false;
  private time = 0;
  private since = 0;
  private counted = 0;
  private lastRank = 0;
  /** 레이스가 끝난 뒤 지난 시간 */
  private done = 0;

  constructor(private readonly on: Handlers) {
    const more = [
      { name: '새 맵', run: () => on.onMap(true) },
      { name: '메인으로', run: () => on.onMain() },
    ];
    this.ready = new Picker($('#ready'), [{ name: '시작하기', run: () => this.begin() }, ...more]);
    this.result = new Picker($('#result'), [
      { name: '다시 하기', run: () => { this.again = true; on.onMap(false); } }, ...more,
    ]);
  }

  get drive(): boolean {
    return this.race?.phase === 'countdown' || this.race?.phase === 'racing';
  }
  get engine(): boolean {
    return this.race !== null && this.race.phase !== 'ready' && this.race.me.stall === 0;
  }

  enter(): void {}

  leave(): void {
    this.clear();
    this.race = null;
    this.again = false;
    delete document.body.dataset.screen;
  }

  private clear(): void {
    if (!$('#ready').hidden) this.ready.hide();
    if (!$('#result').hidden) this.result.hide();
    this.hud.hidden = true;
    this.count.textContent = this.notice.textContent = '';
    this.help.classList.add('off');
  }

  mapped(course: Course): Pose {
    this.clear();
    this.race = new Race(course);
    this.time = 0;
    const { slot } = this.race;
    if (this.again) {
      this.begin(slot);
    } else {
      document.body.dataset.screen = 'ready';
      this.ready.show();
    }
    this.again = false;
    return slot;
  }

  private begin(at = this.race!.slot): void {
    this.clear();
    delete document.body.dataset.screen;
    this.race!.begin(at);
    this.since = this.counted = this.lastRank = this.done = 0;
    this.hud.hidden = false;
    this.help.classList.remove('off');
    this.menuButton.classList.remove('off');
  }

  control(keys: CarInput, car: CarState): CarInput {
    return this.race!.control(keys, car);
  }

  step(dt: number, car: CarState): void {
    this.race!.step(dt, car);
  }

  respawn(): Pose | null {
    const race = this.race!;
    const pose = race.phase === 'racing' ? race.me.respawn() : null;
    if (pose) this.on.onSound('starter');
    return pose;
  }

  giveUp(): void {
    this.race?.giveUp();
  }

  pick(step: -1 | 1 | 'ok'): void {
    if (!$('#ready').hidden) this.ready.pick(step);
    else if (!$('#result').hidden) this.result.pick(step);
  }

  update({ dt }: Frame): void {
    const race = this.race!;
    this.time += dt;
    if (race.phase === 'ready') return;
    if (race.phase === 'countdown') {
      const n = Math.ceil(race.left);
      if (n !== this.counted && race.left < 2.999) {
        this.counted = n;
        this.flash(this.count, String(n));
        this.on.onSound('tick');
      }
    } else {
      if (this.since === 0 && race.phase === 'racing') {
        this.flash(this.count, '출발!');
        this.on.onSound('go');
        this.help.classList.add('off');
        this.menuButton.classList.add('off');
      }
      this.since += dt;
      if (this.since > GO && this.count.textContent) this.count.textContent = '';
    }
    this.rank.hidden = race.phase === 'countdown';
    if (race.rank !== this.lastRank) {
      this.rankNow.textContent = String(race.rank);
      this.rankAll.textContent = `/ ${race.racers.length}`;
      if (this.lastRank) this.flash(this.rankNow);
      this.lastRank = race.rank;
    }
    this.left.textContent = `${(race.remaining / 1000).toFixed(race.remaining < 1000 ? 2 : 1)} km`;
    this.clock.textContent = formatTime(race.me.finish ?? race.time);
    this.notice.textContent = race.phase === 'racing' && race.me.stall > 0 ? '시동을 거는 중이에요' : '';
    if (race.phase === 'done') this.finish(race, dt);
  }

  private finish(race: Race, dt: number): void {
    if (!$('#result').hidden) return;
    this.done += dt;
    if (!race.gaveUp && this.done < RESULT_DELAY) return;
    this.count.textContent = '';
    $('#result h1').textContent = race.gaveUp ? '포기했어요' : '완주했어요';
    $('#result-time').textContent = race.gaveUp ? `결승선까지 ${(race.remaining / 1000).toFixed(1)} km 남았어요` : `기록 ${formatTime(race.me.finish!)}`;
    this.hud.hidden = true;
    document.body.dataset.screen = 'result';
    this.result.show();
  }

  /** 글자를 바꾸면서 짧게 강조한다 */
  private flash(el: HTMLElement, text = el.textContent): void {
    el.textContent = text;
    el.getAnimations().forEach((a) => a.cancel());
    el.animate([{ transform: 'scale(1.45)' }, { transform: 'scale(1)' }], { duration: 320, easing: 'ease-out' });
  }

  shoot(camera: THREE.PerspectiveCamera, f: Frame): boolean {
    if (this.race?.phase !== 'ready') return false;
    sunsetShot(camera, f, this.time);
    return true;
  }
}
