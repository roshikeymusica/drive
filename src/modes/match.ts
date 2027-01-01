import type * as THREE from 'three';
import type { Shot } from '../audio/sound';
import { Picker, type Choice } from '../ui/picker';
import type { CarInput, CarState, Ground } from '../vehicle/physics';
import type { Course, Pose } from '../world/gen/course';
import type { Field, Rival } from './field';
import type { Frame, ModeId, Play } from './modes';
import { Race, formatTime } from './race';
import type { BestTime } from './records';
import { sunsetShot } from './title';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const RESULT_DELAY = 1.2; // 통과하고 나서 결과가 뜰 때까지 (초)
const GO = 0.9; // "출발!" 이 떠 있는 시간

export interface Handlers {
  /** 맵을 다시 깐다. fresh 면 새 시드로 */
  onMap: (fresh: boolean) => void;
  onMain: () => void;
  onSound: (shot: Shot) => void;
  /** 내 차가 다른 차와 부딪혔을 때. speed 는 부딪힌 빠르기(m/s) */
  onCrash: (speed: number) => void;
}

/** 준비 화면과 결과 화면. 레이스 모드들이 하나를 같이 쓴다 */
export class MatchUi {
  readonly ready = new Picker($('#ready'));
  readonly result = new Picker($('#result'));

  openReady(title: string, about: string, choices: readonly Choice[], best: readonly BestTime[] | null = null, at = 0): void {
    $('#ready h1').textContent = title;
    $('#ready-about').textContent = about;
    const box = $('#records');
    box.hidden = best === null;
    $('#records p').hidden = !!best?.length;
    $('#records ol').replaceChildren(...(best ?? []).map(({ time, seed }, i) => {
      const row = document.createElement('li');
      for (const [tag, text] of [['span', `${i + 1}위`], ['b', formatTime(time)], ['span', `시드 ${seed}`]] as const) {
        const cell = document.createElement(tag);
        cell.textContent = text;
        row.append(cell);
      }
      return row;
    }));
    this.ready.show(choices, at);
  }

  openResult(title: string, note: string, choices: readonly Choice[]): void {
    $('#result h1').textContent = title;
    $('#result-note').textContent = note;
    this.result.show(choices);
  }

  hide(): void {
    this.ready.hide();
    this.result.hide();
  }
}

/** 준비 화면 → 카운트다운 → 레이스 → 결과. 모드마다 다른 것만 이어받아 채운다 */
export abstract class Match implements Play {
  abstract readonly id: ModeId;
  /** 순위를 겨루는 모드인지 */
  protected abstract readonly ranked: boolean;
  /** 지금 맵의 시드 글자 */
  protected seed = '';
  readonly match = true;
  private race: Race | null = null;
  private field: Field | null = null;
  private ground: Ground | null = null;
  private readonly hud = $('#race');
  private readonly rank = $('#rank');
  private readonly rankNow = $('#rank b');
  private readonly rankAll = $('#rank span');
  private readonly left = $('#race-left');
  private readonly clock = $('#race-time');
  private readonly count = $('#count');
  private readonly bar = $('#boost');
  private readonly barFill = $('#boost-fill');
  private readonly notice = $('#race-notice');
  private readonly help = $('#help');
  private readonly menuButton = $('#menu-open');
  private car: CarState | null = null;
  private boosting = false;
  private full = false;
  /** 다음 맵에서는 준비 화면 없이 바로 카운트다운 */
  private again = false;
  private time = 0;
  private since = 0;
  private counted = 0;
  private lastRank = 0;
  /** 레이스가 끝난 뒤 지난 시간 */
  private done = 0;

  constructor(protected readonly ui: MatchUi, private readonly on: Handlers) {}

  /** 준비 화면을 띄운다 */
  protected abstract showReady(): void;
  /** 결승선을 통과한 순간 한 번 */
  protected finished(_time: number): void {}
  /** 완주했을 때 결과 화면의 큰 글자와 작은 글자 */
  protected resultText(time: number): [string, string] {
    return ['완주했어요', `기록 ${formatTime(time)}`];
  }

  /** 상대 차들. 혼자 달리는 모드는 없다 */
  protected makeField(_race: Race, _ground: Ground): Field | null {
    return null;
  }

  protected more(): Choice[] {
    return [
      { name: '새 맵', run: () => this.on.onMap(true) },
      { name: '메인으로', run: () => this.on.onMain() },
    ];
  }
  protected readyChoices(): Choice[] {
    return [{ name: '시작하기', run: () => this.start() }, ...this.more()];
  }

  get drive(): boolean {
    return this.race?.phase === 'countdown' || this.race?.phase === 'racing';
  }
  get engine(): boolean {
    return this.race !== null && this.race.phase !== 'ready' && this.race.me.stall === 0;
  }

  get rivals(): readonly Rival[] {
    return this.field?.rivals ?? [];
  }
  protected get rankNumber(): number {
    return this.race!.rank;
  }

  enter(): void {}

  leave(): void {
    this.clear();
    this.race = this.field = null;
    this.again = false;
    delete document.body.dataset.screen;
  }

  private clear(): void {
    this.ui.hide();
    this.hud.hidden = true;
    this.count.textContent = this.notice.textContent = '';
    this.help.classList.add('off');
  }

  mapped(course: Course, seed: string, ground: Ground): Pose {
    this.clear();
    this.seed = seed;
    this.ground = ground;
    this.lineUp(course);
    this.time = 0;
    const { slot } = this.race!;
    if (this.again) {
      this.start();
    } else {
      document.body.dataset.screen = 'ready';
      this.showReady();
    }
    this.again = false;
    return slot;
  }

  /** 모두를 출발선에 세운다 */
  private lineUp(course: Course): void {
    this.race = new Race(course);
    this.field = this.makeField(this.race, this.ground!);
  }

  protected start(): void {
    this.clear();
    delete document.body.dataset.screen;
    this.lineUp(this.race!.course); // 난이도가 바뀌었을 수 있다
    this.race!.begin(this.race!.slot);
    this.since = this.counted = this.lastRank = this.done = 0;
    this.car = null;
    this.boosting = this.full = false;
    this.hud.hidden = false;
    this.help.classList.remove('off');
    this.menuButton.classList.remove('off');
  }

  control(keys: CarInput, car: CarState): CarInput {
    return this.race!.control(keys, car);
  }

  step(dt: number, car: CarState, keys: CarInput): void {
    this.race!.step(dt, car, keys);
    const hit = this.field?.step(dt, car) ?? 0;
    if (hit > 1.5) this.on.onCrash(hit);
    this.car = car;
  }

  respawn(): Pose | null {
    const race = this.race!;
    const pose = race.phase === 'racing' ? race.respawn(race.me, this.field?.cars()) : null;
    if (pose) this.on.onSound('starter');
    return pose;
  }

  giveUp(): void {
    this.race?.giveUp();
  }

  pick(step: -1 | 1 | 'ok'): void {
    (this.ui.ready.shown ? this.ui.ready : this.ui.result).pick(step);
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
    this.showBoost(race);
    this.rank.hidden = !this.ranked || race.phase === 'countdown';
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

  private showBoost(race: Race): void {
    const level = this.car ? race.me.boost.level(this.car) : 0;
    const boosting = this.car !== null && this.car.boost > 0;
    const full = !boosting && level >= 1;
    if (boosting && !this.boosting) this.on.onSound('boost');
    if (full && !this.full) this.on.onSound('full');
    this.boosting = boosting;
    this.full = full;
    this.barFill.style.transform = `scaleX(${level})`;
    this.bar.classList.toggle('on', boosting);
    this.bar.classList.toggle('full', full);
    this.bar.setAttribute('aria-valuenow', String(Math.floor(level * 100)));
  }

  private finish(race: Race, dt: number): void {
    if (this.ui.result.shown) return;
    if (this.done === 0 && !race.gaveUp) this.finished(race.me.finish!);
    this.done += dt;
    if (!race.gaveUp && this.done < RESULT_DELAY) return;
    this.count.textContent = '';
    this.hud.hidden = true;
    document.body.dataset.screen = 'result';
    const [title, note] = race.gaveUp
      ? ['포기했어요', `결승선까지 ${(race.remaining / 1000).toFixed(1)} km 남았어요`]
      : this.resultText(race.me.finish!);
    this.ui.openResult(title, note, [{ name: '다시 하기', run: () => { this.again = true; this.on.onMap(false); } }, ...this.more()]);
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
