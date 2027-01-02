import type * as THREE from 'three';
import type { Shot } from '../audio/sound';
import { approach } from '../core/math';
import { seedFromText } from '../core/random';
import { Picker, type Choice, type Option, type PickStep } from '../ui/picker';
import type { CarInput, CarState, Ground } from '../vehicle/physics';
import { Notes } from '../ui/notes';
import type { Course, Pose } from '../world/gen/course';
import type { Road } from '../world/gen/road';
import { SKIES, TIMES } from '../world/gen/weather';
import { Autopilot } from './autopilot';
import type { Rival, Rivals } from './field';
import { FinishCam } from './finishCam';
import type { Frame, ModeId, Play } from './modes';
import { Race, formatTime } from './race';
import type { BestTime } from './records';
import { standings, type Standing } from './standings';
import { sunsetShot } from './title';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const RESULT_DELAY = 3.6; // 통과하고 나서 결과가 뜰 때까지 (초)
const SKIP_AFTER = 0.6; // 운전하느라 누르던 키에 바로 넘어가지 않게 하는 시간
const SLOW = 0.25; // 통과한 뒤의 느린 화면
const PREPARE = 1500; // 상대가 결승선에서 이만큼 남으면 그 주변을 미리 만든다
const GO = 0.9; // "출발!" 이 떠 있는 시간

export interface Handlers {
  /** 맵을 다시 깐다. fresh 면 새 시드로 */
  onMap: (fresh: boolean) => void;
  onMain: () => void;
  /** 손님이던 내가 방장이 됐다. 주소에서 전 방의 링크를 지운다 */
  onHost: () => void;
  /** 그 시드의 맵을 깐다 */
  onSeed: (seed: string) => void;
  /** Duel 에서 친구 상대, AI 상대로 넘어간다 */
  onFriend: () => void;
  onAi: () => void;
  /** 지금 맵에서 결승선만 옮긴다. goal 은 정하고 싶은 거리(m)이고, null 이면 기본 자리 */
  onGoal: (goal: number | null) => { course: Course; ground: Ground };
  /** 결승선을 그 z 로 옮긴다 */
  onFinish: (z: number | null) => { course: Course; ground: Ground };
  /** 출발 자리가 바뀌어 내 차를 옮긴다 */
  onPlace: (pose: Pose) => void;
  onSound: (shot: Shot) => void;
  /** 내 차가 다른 차와 부딪혔을 때. speed 는 부딪힌 빠르기(m/s) */
  onCrash: (speed: number) => void;
}

/** 준비 화면과 결과 화면. 레이스 모드들이 하나를 같이 쓴다 */
export class MatchUi {
  readonly ready = new Picker($('#ready'));
  readonly result = new Picker($('#result'));
  readonly notes = new Notes();

  openReady(title: string, about: string, choices: readonly Choice[], best: readonly BestTime[] | null = null, at: number | null = 0, options: readonly Option[] = []): void {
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
    this.friend(false);
    this.showMap(true);
    $('#ready .options').hidden = options.length === 0;
    this.ready.show(choices, at, options);
  }

  /** 이번 맵의 성격과 시간대, 날씨 */
  map({ style, weather }: Road): void {
    const sky = SKIES[weather.sky];
    const line = (name: string, about: string) => {
      const row = document.createElement('span');
      const label = document.createElement('b');
      label.textContent = name;
      row.append(label, about);
      return row;
    };
    $('#ready-map').replaceChildren(line(style.name, style.about), line(`${TIMES[weather.time].name} · ${sky.name}`, sky.note));
  }
  showMap(shown: boolean): void {
    $('#ready-map').hidden = !shown;
  }

  /** 친구와 할 때만 쓰는 이름과 방 */
  friend(shown: boolean): void {
    $('#friend').hidden = !shown;
    this.ip(false);
  }
  /** 서로의 IP 주소가 보인다는 안내 */
  ip(shown: boolean): void {
    $('#friend-ip').hidden = !shown;
  }
  /** 방에 있는 사람들. tags 는 이름 옆의 작은 표시. wrap 이면 여러 명이 한 줄에 이어서 나온다 */
  people(rows: readonly { name: string; tags?: readonly string[] }[], wrap = false): void {
    const box = $('#friend-people');
    box.hidden = rows.length === 0;
    box.classList.toggle('wrap', wrap);
    box.replaceChildren(...rows.map(({ name, tags = [] }) => {
      const li = document.createElement('li');
      li.textContent = name;
      for (const t of tags) li.append(Object.assign(document.createElement('em'), { textContent: t }));
      return li;
    }));
  }
  /** 링크를 복사하고 어떻게 됐는지 알려 준다 */
  async copy(link: string): Promise<void> {
    const line = $('#friend-note');
    try {
      await navigator.clipboard.writeText(link);
      line.textContent = '링크를 복사했어요. 친구에게 보내 주세요';
    } catch {
      line.textContent = link; // 복사가 막힌 브라우저에서는 직접 긁어 갈 수 있게 보여 준다
    }
  }

  /** rows 는 순위표. 혼자 달리는 모드는 비어 있다 */
  openResult(title: string, note: string, rows: readonly Standing[], choices: readonly Choice[]): void {
    this.fillResult(title, note, rows);
    this.result.show(choices);
  }
  /** 고르던 버튼은 그대로 두고 글자만 바꾼다 */
  fillResult(title: string, note: string, rows: readonly Standing[]): void {
    $('#result h1').textContent = title;
    $('#result-note').textContent = note;
    const table = $('#standings');
    table.hidden = rows.length === 0;
    table.replaceChildren(...rows.map((r) => {
      const row = document.createElement('li');
      row.classList.toggle('me', r.mine);
      row.append(...[`${r.place}위`, r.name, r.note].map((text) => {
        const cell = document.createElement('span');
        cell.textContent = text;
        return cell;
      }));
      return row;
    }));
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
  /** 결과에 순위표를 보여 주는지 */
  protected abstract readonly listed: boolean;
  /** 지금 맵의 시드 글자 */
  protected seed = '';
  readonly match = true;
  protected race: Race | null = null;
  private field: Rivals | null = null;
  protected ground: Ground | null = null;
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
  protected car: CarState | null = null;
  private boosting = false;
  private full = false;
  /** 다음 맵에서는 준비 화면 없이 바로 카운트다운 */
  protected again = false;
  private time = 0;
  private since = 0;
  private counted = 0;
  private lastRank = 0;
  /** 레이스가 끝난 뒤 지난 시간. 느린 화면과 상관없이 흐른다 */
  private done = 0;
  private pace = 1;
  private skipped = false;
  private announced = false;
  /** 통과하거나 포기한 순간의 순위표 */
  protected table: Standing[] | null = null;
  private pilot: Autopilot | null = null;
  private cam: FinishCam | null = null;
  private goal: Pose | null = null;

  constructor(protected readonly ui: MatchUi, private readonly on: Handlers) {}

  /** 준비 화면을 띄운다 */
  protected abstract showReady(): void;
  /** 결승선을 통과한 순간 한 번 */
  protected finished(_time: number): void {}
  /** 끝났을 때 결과 화면의 큰 글자와 작은 글자 */
  protected abstract resultText(race: Race): [string, string];
  protected gaveUpText(race: Race): [string, string] {
    return ['포기했어요', `결승선까지 ${(race.remaining / 1000).toFixed(1)} km 남았어요`];
  }

  protected makeRace(course: Course): Race {
    return new Race(course);
  }

  /** 상대 차들. 혼자 달리는 모드는 없다 */
  protected makeField(_race: Race, _ground: Ground): Rivals | null {
    return null;
  }

  protected more(): Choice[] {
    return [
      { name: '새 맵', run: () => this.on.onMap(true) },
      { name: '메인으로', run: () => this.on.onMain() },
    ];
  }
  protected resultChoices(): Choice[] {
    return [{ name: '다시 하기', run: () => { this.again = true; this.on.onMap(false); } }, ...this.more()];
  }
  protected readyChoices(): Choice[] {
    return [{ name: '시작하기', run: () => this.start() }, ...this.more()];
  }

  get drive(): boolean {
    return this.race?.phase === 'countdown' || this.race?.phase === 'racing';
  }
  get engine(): boolean {
    return this.race !== null && this.race.phase !== 'ready' && (this.focus?.racer ?? this.race.me).stall === 0;
  }

  get rate(): number {
    return this.pace;
  }
  get rivals(): readonly Rival[] {
    return this.field?.rivals ?? [];
  }
  /** 상대가 먼저 통과했으면 그 차를 찍는다 */
  get focus(): Rival | null {
    const race = this.race;
    if (!race || race.phase !== 'done' || race.gaveUp) return null;
    return this.winner;
  }
  /** Duel 에서 이긴 상대. 내가 이겼거나 아직이면 null */
  protected get winner(): Rival | null {
    return this.rivals.find((r) => r.racer === this.race?.winner) ?? null;
  }
  get ahead(): { x: number; z: number } | null {
    const race = this.race;
    if (!race?.duel || race.phase !== 'racing' || !this.rivals.some((r) => race.course.length - r.racer.dist < PREPARE)) return null;
    return this.goal ??= race.course.spot(race.course.length, 0);
  }

  enter(): void {}

  leave(): void {
    this.clear();
    this.race = this.field = null;
    this.restart();
    this.again = false;
    delete document.body.dataset.screen;
  }

  /** 지난 판의 엔딩을 지운다 */
  private restart(): void {
    this.since = this.counted = this.lastRank = this.done = 0;
    this.pace = 1;
    this.skipped = this.announced = false;
    this.table = this.pilot = this.cam = this.goal = null;
  }

  private clear(): void {
    this.ui.hide();
    this.hud.hidden = true;
    this.count.textContent = this.notice.textContent = '';
    this.count.classList.remove('long');
    this.help.classList.add('off');
  }

  mapped(course: Course, seed: string, ground: Ground): Pose {
    this.clear();
    this.seed = seed;
    this.ground = ground;
    this.ui.map(course.road);
    this.lineUp(course);
    this.restart();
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
  protected lineUp(course: Course): void {
    this.race = this.makeRace(course);
    this.field = this.makeField(this.race, this.ground!);
  }

  protected start(): void {
    this.clear();
    delete document.body.dataset.screen;
    this.lineUp(this.race!.course); // 난이도가 바뀌었을 수 있다
    this.race!.begin(this.race!.slot);
    this.restart();
    this.car = null;
    this.boosting = this.full = false;
    this.hud.hidden = false;
    this.help.classList.remove('off');
    this.menuButton.classList.remove('off');
  }

  control(keys: CarInput, car: CarState): CarInput {
    return this.pilot?.keys ?? this.race!.control(keys, car);
  }

  step(dt: number, car: CarState, keys: CarInput): void {
    const { taken } = this.race!.me;
    const pads = taken.size;
    this.race!.step(dt, car, keys);
    if (taken.size > pads) this.on.onSound('pad');
    const hit = this.field?.step(dt, car) ?? 0;
    if (hit > 1.5) this.on.onCrash(hit);
    this.settle();
    this.car = car;
    if (this.race!.phase !== 'done') return;
    this.table ??= this.standing();
    if (this.race!.gaveUp) return;
    this.pilot ??= new Autopilot(this.race!, this.field, car, seedFromText(this.seed));
    this.pilot.step(dt, car);
  }

  /** 승자를 정한다. 모든 차를 한 번씩 계산한 뒤마다 부른다 */
  protected settle(): void {
    this.race!.settle();
  }
  /** 결과를 보여 줘도 되는지 */
  protected get settled(): boolean {
    return true;
  }

  /** 지금의 순위표 */
  protected standing(): Standing[] {
    const race = this.race!;
    if (!this.listed) return [];
    return standings([
      { name: '나', racer: race.me, mine: true },
      ...this.rivals.map(({ name, racer }) => ({ name, racer, mine: false })),
    ], race.course.length, race.gaveUp);
  }

  respawn(): Pose | null {
    const race = this.race!;
    const pose = race.phase === 'racing' ? race.respawn(race.me, this.field?.cars()) : null;
    if (pose) this.on.onSound('starter');
    return pose;
  }

  giveUp(): void {
    this.race?.giveUp();
    if (this.race?.gaveUp) this.table ??= this.standing();
  }

  skip(): void {
    if (this.done > SKIP_AFTER) this.skipped = true;
  }

  pick(step: PickStep): void {
    (this.ui.ready.shown ? this.ui.ready : this.ui.result).pick(step);
  }

  update({ dt, real }: Frame): void {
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
      if (race.phase === 'racing' && this.since > GO && this.count.textContent) this.count.textContent = '';
    }
    if (race.phase === 'done') {
      this.finish(race, real);
      return;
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
    this.notice.textContent = this.noticeText(race);
  }

  protected noticeText(race: Race): string {
    return race.phase === 'racing' && race.me.stall > 0 ? '시동을 거는 중이에요' : '';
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

  private finish(race: Race, real: number): void {
    if (this.ui.result.shown) {
      this.pace = approach(this.pace, 1, real);
      return;
    }
    if (!race.gaveUp) {
      if (this.done === 0) {
        if (race.me.finish !== null) this.finished(race.me.finish);
        document.body.dataset.screen = 'ending';
        this.count.textContent = this.notice.textContent = '';
      }
      if (!this.announced && this.settled) {
        this.announced = true;
        const text = this.resultText(race)[0];
        this.count.classList.toggle('long', text.length > 6);
        this.flash(this.count, text);
        this.notice.textContent = document.body.dataset.touch === undefined ? '아무 키나 누르면 넘어가요' : '화면을 누르면 넘어가요';
      }
      this.done += real;
      this.pace = approach(this.pace, SLOW, real * 5);
      if (!this.settled || (this.done < RESULT_DELAY && !this.skipped)) return;
    }
    this.count.textContent = '';
    this.hud.hidden = true;
    document.body.dataset.screen = 'result';
    this.showResult(race);
  }

  /** 결과 화면이 떠 있으면 지금 상태로 다시 그린다 */
  protected refreshResult(): void {
    if (this.race && this.ui.result.shown) this.showResult(this.race);
  }

  private showResult(race: Race): void {
    const [title, note] = race.gaveUp ? this.gaveUpText(race) : this.resultText(race);
    this.ui.openResult(title, note, this.table ?? [], this.resultChoices());
  }

  /** 글자를 바꾸면서 짧게 강조한다 */
  private flash(el: HTMLElement, text = el.textContent): void {
    el.textContent = text;
    el.getAnimations().forEach((a) => a.cancel());
    el.animate([{ transform: 'scale(1.45)' }, { transform: 'scale(1)' }], { duration: 320, easing: 'ease-out' });
  }

  shoot(camera: THREE.PerspectiveCamera, f: Frame): number {
    const race = this.race;
    if (race?.phase === 'ready') {
      sunsetShot(camera, f, this.time);
      return 1;
    }
    if (race?.phase !== 'done' || race.gaveUp) return 0;
    const winner = this.focus;
    const crossed = (winner?.racer ?? race.me).finish !== null;
    this.cam ??= new FinishCam(race.course, this.ground!, race.course.road.nearest(f.x, f.z, 60)?.d ?? 0, crossed);
    const others = this.field?.cars(winner?.car) ?? [];
    if (winner && this.car) others.push(this.car);
    // 승자가 나중에 정해져 찍는 차가 바뀌면 다른 장면으로 친다
    return 1 + this.cam.shoot(camera, f, this.ui.result.shown, others) + (winner ? 10 : 0);
  }
}
