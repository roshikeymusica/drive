import { DRIVERS, LEVELS, type Level } from '../config/ai';
import { defaultTuning } from '../config/tuning';
import { seedFromText } from '../core/random';
import { keepAwake } from '../core/awake';
import { Blacklist, MEMO_MAX, type Ban } from '../net/bans';
import { Door, TRIES, Visitor, type End, type Link } from '../net/door';
import { MAX_PEOPLE, Party } from '../net/party';
import { PartyField } from '../net/partyField';
import { AI_ID, type Gone, type Member, type RoomState, type Row, type Start } from '../net/partyWire';
import { dial, isRoomCode, joinRoom, openRoom, type OpenRoom, type Room, type Trouble } from '../net/peer';
import { NAME_MAX } from '../net/wire';
import { browserId, loadName, saveName } from '../ui/me';
import { typing, type Choice, type Option } from '../ui/picker';
import { roomLink } from '../ui/seedBar';
import type { CarInput, CarState, Ground } from '../vehicle/physics';
import type { Course, Pose } from '../world/gen/course';
import type { Rival } from './field';
import { TROUBLE, askText, passwordRow } from './friendMatch';
import { Judge } from './judge';
import { Match, type Handlers, type MatchUi } from './match';
import type { Frame } from './modes';
import { Race, formatTime } from './race';
import { MAX_SEED } from './route';
import { LIMITS, MAX_CARS, ORDERS, aiCount, defaultRules, kindOf, lineUpOrder, readGoal, stepGoal, type Kind, type Order, type Rules } from './rules';
import { gapText, type Standing } from './standings';

const AIS: readonly (Level | null)[] = [null, 'easy', 'normal', 'hard'];
const SETTLE = 250; // 거리를 이만큼 더 바꾸지 않으면 결승선 자리를 찾는다 (ms)
const TICK = 250;
const SEND_EVERY = 14; // 내 차의 상태는 1초에 60번쯤 (ms)
const AI_EVERY = 50; // AI 의 상태는 1초에 20번쯤 (ms)
const HITCH = 0.15; // 화면이 이보다 오래 멈췄으면 AI 를 이어서 계산한다 (초)
const FROZEN = 3500; // tick 이 이만큼 늦으면 브라우저가 게임을 멈췄던 것이다 (ms)
const JUST = 5000;
const LOOK = 2500; // 다른 차를 보기 전에 그 주변을 만들어 두는 시간 (ms)
const RETABLE = 500; // 기다리는 동안 순위표를 새로 적는 간격 (ms)
const HURRY = 10; // 끝나기 이만큼 전부터 남은 시간을 크게 보여 준다 (초)
const day = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium' });
const meters = (m: number) => `${Math.round(m).toLocaleString('ko-KR')} m`;

/** 목록에서 옆의 값. 끝에서는 반대쪽으로 돌아간다 */
function turn<T>(list: readonly T[], now: T, by: -1 | 1): T {
  return list[(list.indexOf(now) + by + list.length) % list.length]!;
}

const storage = () => {
  try {
    return localStorage;
  } catch {
    return null; // 저장소를 막아 둔 브라우저
  }
};

/** alone: 방 없이 혼자, name: 이름을 정하는 중, making: 잇는 중, ask: 비밀번호를 적는 중, room: 방 안, trouble: 못 들어갔거나 떨어짐 */
type Where = 'alone' | 'name' | 'making' | 'ask' | 'room' | 'trouble';

/**
 * 차 수, AI, 코스, 규칙을 정해서 혼자 또는 친구와 달리는 레이스. 출발할 때의 차 수에 따라 규칙이 달라진다.
 * 방의 상태는 Party, 차들은 PartyField, 끝과 순위는 Judge 가 맡고, 여기서는 그것들을 화면과 잇는다.
 * 방을 만들지 않아도 나 혼자 있는 Party 를 쓴다.
 */
export class CustomMatch extends Match {
  readonly id = 'custom';
  private where: Where = 'alone';
  /** 링크로 들어온 손님이면 그 방의 코드 */
  private invited: string | null = null;
  private code = '';
  private name = '';
  /** 방장이 정했거나 손님이 적은 비밀번호. 저장하지 않는다 */
  private password = '';
  private chances = TRIES;
  private party: Party | null = null;
  /** 메인에 다녀와도 내가 정한 규칙은 남는다 */
  private kept = defaultRules();
  private room: Room | OpenRoom | null = null;
  private door: Door | null = null;
  private visitor: Visitor | null = null;
  private trouble: [string, string] = TROUBLE.blocked;
  private readonly blacklist = new Blacklist(storage());
  /** 방 화면 위에 잠깐 띄운 것: 블랙리스트 관리, 추방할지 묻기(그 사람의 번호) */
  private panel: 'bans' | number | null = null;
  private panelNote = '';
  private timer = 0;
  /** 화면이 가려진 동안 도는 시계를 멈춘다 */
  private rouse: (() => void) | null = null;
  /** 마지막으로 tick 이 불린 때와, 브라우저가 게임을 멈췄다가 깨운 때 (ms) */
  private tickedAt = 0;
  private frozeAt = 0;
  private loaded = false;
  /** 결승선 자리를 찾기를 기다리는 중 */
  private waiting = 0;
  /** 차를 세우는 중이라 방의 상태가 바뀌어도 화면을 다시 그리지 않는다 */
  private placing = false;
  /** 글자를 적는 중이라 미뤄 둔 화면이 있는지 */
  private stale = false;
  /** 지난 판의 순위 순서 */
  private last: string[] = [];

  /** 지금 달리고 있거나 방금 끝난 판. 방 화면에서는 null */
  private entry: Start | null = null;
  private cars: PartyField | null = null;
  /** 방장만 갖고 있다 */
  private judge: Judge | null = null;
  /** 정해진 순위. 아직이면 null */
  private rows: Row[] | null = null;
  /** 레이스 중에 방에서 떨어졌는지 */
  private broken = false;
  /** 달리는 사람들의 이름. 나간 사람의 이름도 결과에 나온다 */
  private names = new Map<number, string>();
  private gone = new Set<number>();
  /** 통과한 차들의 기록. 나간 차의 것도 남는다 */
  private times = new Map<number, number>();
  private lateSaid = false;
  private closingSaid = false;
  private keys: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: true };
  private sentAt = 0;
  private aiAt = 0;
  private tableAt = 0;
  /** 통과한 뒤에 보고 있는 차와, 다음에 볼 차 */
  private watching: Rival | null = null;
  private coming: Rival | null = null;
  private comingAt = 0;

  constructor(ui: MatchUi, private readonly hands: Handlers) {
    super(ui, hands);
    document.addEventListener('visibilitychange', () => {
      this.rouse?.();
      this.rouse = document.hidden ? keepAwake(AI_EVERY, () => this.unseen()) : null;
      if (this.where !== 'room') return;
      this.party?.setAway(document.hidden);
      if (!document.hidden) this.cars?.jumped(); // 돌아오자마자 뒤차에 받히지 않게 잠깐 충돌을 끈다
    });
    addEventListener('pagehide', () => this.hangUp());
  }

  // ---- 지금 상태
  private get state(): RoomState {
    return this.party!.state;
  }
  private get rules(): Rules {
    return this.state.rules;
  }
  private get me(): number {
    return this.party!.me;
  }
  private get host(): boolean {
    return this.invited === null;
  }
  private get grid(): readonly number[] {
    return this.entry?.grid ?? this.state.grid;
  }
  private get kind(): Kind {
    return kindOf(this.grid.length);
  }
  /** 여럿이 달리는 판인지. 누가 나가도 그 판이 끝날 때까지 그대로다 */
  private get together(): boolean {
    return this.entry !== null && this.entry.grid.filter((id) => id < AI_ID).length > 1;
  }
  /** 통과하거나 포기한 뒤 남은 차들을 기다리는 중인지 */
  private get lingering(): boolean {
    return this.entry !== null && this.race?.phase === 'done' && !this.rows && !this.broken;
  }
  get distance(): number | null {
    return this.host ? (this.party?.state.rules ?? this.kept).goal : null;
  }
  get finishAt(): number | null | undefined {
    return this.host ? undefined : this.party?.state.finish ?? null;
  }
  get live(): boolean {
    return this.together;
  }
  get rate(): number {
    // 남은 사람들이 달리는 동안에는 느린 화면을 쓰지 않는다
    return this.together && !this.rows ? 1 : super.rate;
  }
  protected get ranked(): boolean {
    return this.kind !== 'solo';
  }
  protected get listed(): boolean {
    return this.kind === 'rank';
  }

  // ---- 들어오고 나가기
  /** 들어오기 전에 부른다. 그 방에 들어간다 */
  invite(code: string): void {
    this.invited = code;
    this.where = 'name';
    this.name = loadName();
  }

  leave(): void {
    clearTimeout(this.waiting);
    this.waiting = 0;
    super.leave();
    this.hangUp();
    this.ui.friend(false);
    this.ui.notes.clear();
    this.reset();
    if (this.host && this.party) this.kept = this.rules;
    this.party = null;
    this.invited = this.entry = null;
    this.where = 'alone';
    this.password = '';
    this.last = [];
    this.panel = null;
  }

  private hangUp(): void {
    clearInterval(this.timer);
    this.visitor?.leave();
    this.door?.close();
    this.party?.leave();
    this.visitor = this.door = null;
    this.room?.close();
    this.room = null;
  }

  private makeParty(from: RoomState | null): Party {
    return new Party(this.host, {
      name: this.name || '나', rules: from?.rules ?? (this.host ? this.kept : defaultRules()), seed: this.seed || '-', finish: from?.finish ?? null, grid: from?.grid ?? [0], locked: false, secret: this.password !== '',
    }, {
      onState: (now, was) => this.changed(now, was),
      onGone: (who, why) => this.someoneLeft(who, why),
      onStart: (s) => this.begin(s),
      onHit: (peer, h) => this.cars?.hit(peer, h),
      onPacket: (peer, p) => this.cars?.receive(peer, p),
      onFinish: (car, time) => this.crossed(car, time),
      onLate: (car, at) => this.judge?.late(car, at),
      onGiveUp: (car) => {
        if (!this.entry || this.rows) return;
        this.judge?.quit(car, 'gaveup');
        this.say(`${this.nameOf(car)} 님이 포기했어요`);
      },
      onEnd: (rows) => this.concluded(rows),
      onClosed: (why) => this.fell(why),
    }, { dial });
  }

  private connect(): void {
    this.name = saveName(this.name);
    this.hangUp();
    this.where = 'making';
    const onTrouble = (why: Trouble) => this.fail(why);
    this.tickedAt = Date.now();
    this.timer = window.setInterval(() => this.tick(), TICK);
    if (this.invited !== null) {
      if (!isRoomCode(this.invited)) return this.fail('missing');
      this.password = '';
      this.room = joinRoom('custom', this.invited, { onTrouble, onLink: (link) => { this.visitor = new Visitor(link, { name: this.name, id: browserId() }, {
        onAsk: (left) => {
          this.chances = left;
          this.password = '';
          this.where = 'ask';
          this.showReady();
        },
        onIn: (link) => this.entered(link),
        onEnd: (why) => this.fail(why),
      }); } });
    } else {
      const party = this.party = this.makeParty(this.party && this.state);
      // 친구가 들어올 자리는 있어야 한다
      if (party.state.rules.cars < 2) party.set({ rules: { ...party.state.rules, cars: 2 } });
      this.openDoor(party);
    }
    this.showReady();
  }

  /** 방장: 새 방 링크를 만들고 오는 사람을 맞는다 */
  private openDoor(party: Party): void {
    this.code = '';
    const door = this.door = new Door({
      full: () => party.state.members.length >= Math.min(MAX_PEOPLE, party.state.rules.cars),
      admit: (link, who) => party.admit(link, who),
      banned: (who, at) => this.blacklist.has(who.id, at),
      onOld: () => this.say('버전이 다른 친구가 들어오려고 했어요. 둘 다 새로고침해 주세요'),
    });
    door.password = this.password;
    this.room = openRoom('custom', {
      onLink: (link) => door.knock(link),
      onTrouble: () => {
        // 이미 열린 방에서 링크를 바꾸다가 안 된 것이면 전 링크를 그대로 쓴다
        if (this.where === 'room') this.say('링크를 바꾸지 못했어요. 전 링크를 그대로 써요');
        else this.fail('blocked');
      },
      onCode: (code) => {
        if (this.where === 'room') this.say('방 링크를 바꿨어요. 새 링크를 보내 주세요');
        this.code = code;
        this.where = 'room';
        this.refresh();
      },
    });
  }

  private entered(link: Link): void {
    this.visitor = null;
    this.party = this.makeParty(null);
    this.party.join(link);
  }

  private tick(): void {
    this.thaw();
    this.party?.tick();
    this.door?.tick();
    this.visitor?.tick();
    if (this.stale && !typing()) this.refresh();
    // 다른 탭에 가 있으면 화면은 멈춰도 여기는 돌아간다. 기다리는 사람이 끝을 볼 수 있게 답한다
    if (document.hidden && this.together && this.entry && !this.rows) this.progress((this.party!.shared() - this.entry.at) / 1000);
  }

  /** 브라우저가 게임을 멈췄다가 방금 깨웠는지 */
  private thaw(): boolean {
    const now = Date.now();
    if (now - this.tickedAt > FROZEN) this.frozeAt = now;
    this.tickedAt = now;
    return now - this.frozeAt < JUST;
  }

  private fail(why: keyof typeof TROUBLE): void {
    this.trouble = TROUBLE[why];
    this.hangUp();
    this.where = 'trouble';
    if (this.race?.phase === 'ready') this.showReady();
  }

  /** 손님이 방에서 떨어졌다. 방장이 나가거나 끊기면 메뉴든 레이스든 거기서 끝난다 */
  private fell(why: End | 'kicked'): void {
    this.trouble = why === 'kicked' ? ['방에서 추방됐어요', '방장이 내보냈어요']
      : why === 'lost' && this.thaw() ? ['자리를 비운 사이에 연결이 끊어졌어요', '다시 참가하기를 누르면 방에 들어갈 수 있어요']
      : ['호스트의 연결이 끊어졌어요', '이 방은 끝났어요'];
    this.panel = null;
    if (!this.entry) {
      this.hangUp();
      this.where = 'trouble';
      return this.showReady();
    }
    if (!this.rows) {
      this.broken = true;
      if (this.cars) this.cars.over = true;
      this.race!.abort();
      this.table = [];
    } else this.say(this.trouble[0]); // 결과표는 그대로 두고 알려 준다
    this.hangUp();
    this.where = 'trouble';
    this.refreshResult();
  }

  private someoneLeft(who: Member, why: Gone): void {
    this.say({ left: `${who.name} 님이 나갔어요`, lost: `${who.name} 님과 연결이 끊겼어요`, kicked: `${who.name} 님이 추방됐어요` }[why]);
    if (this.panel === who.id) this.panel = null;
    if (!this.entry?.grid.includes(who.id) || this.rows) return;
    this.gone.add(who.id);
    this.judge?.quit(who.id, 'left');
    this.cars?.remove(who.id);
    const { rivals } = this;
    if (this.watching && !rivals.includes(this.watching)) this.watching = null;
    if (this.coming && !rivals.includes(this.coming)) this.coming = null;
  }

  private say(text: string, key = ''): void {
    this.ui.notes.show(text, key);
  }
  private nameOf(id: number): string {
    return this.names.get(id) ?? (id >= AI_ID ? DRIVERS[id - AI_ID]?.name : this.party?.state.members.find((m) => m.id === id)?.name) ?? '';
  }

  // ---- 방의 상태
  /** 방의 상태가 바뀌었다. 손님은 여기서 방장의 맵을 따라간다 */
  private changed(now: RoomState, was: RoomState | null): void {
    if (was) this.announce(now, was);
    else {
      this.where = 'room';
      if (document.hidden) this.party!.setAway(true);
    }
    if (this.entry) {
      if (this.rows) this.refreshResult();
      return;
    }
    if (this.host) {
      if (!this.placing) this.arrange();
      return;
    }
    if (now.seed !== this.seed || !was) return this.hands.onSeed(now.seed);
    if (now.finish !== was.finish) {
      const { course, ground } = this.hands.onFinish(now.finish);
      this.ground = ground;
      this.lineUp(course);
      this.hands.onPlace(this.race!.slot);
    } else if (JSON.stringify([now.grid, now.rules]) !== JSON.stringify([was.grid, was.rules])) {
      this.lineUp(this.race!.course);
      this.hands.onPlace(this.race!.slot);
    }
    this.refresh();
  }

  /** 누가 들어왔는지, 방장이 무엇을 바꿨는지 알린다 */
  private announce(now: RoomState, was: RoomState): void {
    for (const m of now.members) {
      const old = was.members.find((x) => x.id === m.id);
      if (!old) this.say(`${m.name} 님이 들어왔어요`);
      else if (m.away && !old.away && m.id !== this.me) this.say(`${m.name} 님이 자리를 비웠어요`, `away${m.id}`);
      else if (!m.away && old.away && m.id !== this.me) this.say(`${m.name} 님이 돌아왔어요`, `away${m.id}`);
    }
    if (this.host) return; // 내가 바꾼 것은 안다
    const names: string[] = [];
    const a = now.rules;
    const b = was.rules;
    if (a.cars !== b.cars) names.push('전체 차 수');
    if (a.ai !== b.ai) names.push('AI');
    if (now.seed !== was.seed) names.push('시드');
    if (a.goal !== b.goal) names.push('결승점');
    if (a.limit !== b.limit) names.push('종료 시간');
    if (a.crash !== b.crash) names.push('차끼리 충돌');
    if (a.order !== b.order) names.push('출발 순서');
    if (names.length) this.say(`방장이 옵션을 바꿨어요: ${names.join(', ')}`, `option-${names.join()}`);
    if (now.locked !== was.locked) this.say(now.locked ? '방장이 방을 잠갔어요' : '방장이 방을 열었어요', 'lock');
    if (now.secret !== was.secret) this.say(now.secret ? '방에 비밀번호가 생겼어요' : '방의 비밀번호가 없어졌어요', 'secret');
  }

  /** 방장: 출발 자리를 다시 정하고 거기에 맞춰 세운다 */
  private arrange(): void {
    if (this.race?.phase !== 'ready') return;
    const before = JSON.stringify([this.state.grid, this.rules]);
    this.placing = true;
    this.party!.set({ grid: this.order() });
    this.placing = false;
    if (JSON.stringify([this.state.grid, this.rules]) !== before || this.cars?.rivals.length !== this.grid.length - 1 || this.shownRules !== this.ruleKey()) {
      this.lineUp(this.race.course);
      this.hands.onPlace(this.race.slot);
    }
    this.refresh();
  }
  /** 지금 서 있는 차들이 어떤 규칙으로 선 것인지 */
  private shownRules = '';
  private ruleKey(): string {
    const { ai, crash, limit, order } = this.rules;
    return JSON.stringify([ai, crash, limit, order, this.grid]);
  }

  private refresh(): void {
    if (this.race?.phase !== 'ready') return;
    this.stale = typing();
    if (!this.stale) this.showReady();
  }

  /** 출발 자리 순서대로 세운 차들의 번호 */
  private order(): number[] {
    const { members, rules } = this.state;
    const ids = [...members.map((m) => m.id), ...DRIVERS.slice(0, aiCount(rules, members.length)).map((_, i) => AI_ID + i)];
    return lineUpOrder(rules.order, ids.map(String), seedFromText(this.seed), this.party!.played, this.last).map(Number);
  }

  // ---- 맵과 출발 자리
  mapped(course: Course, seed: string, ground: Ground): Pose {
    if (this.entry) {
      // 한 판이 끝나고 방으로 돌아왔다
      if (this.rows) this.last = this.rows.map((r) => String(r.car));
      this.reset();
      this.entry = null;
      this.party?.rest();
    }
    clearTimeout(this.waiting);
    this.waiting = 0;
    this.loaded = false;
    this.seed = seed;
    this.party ??= this.makeParty(null);
    return super.mapped(course, seed, ground);
  }
  ready(): void {
    this.loaded = true;
    this.refresh();
  }

  private reset(): void {
    this.judge = this.rows = this.watching = this.coming = null;
    this.broken = this.lateSaid = this.closingSaid = false;
    this.times.clear();
    this.gone.clear();
    this.names.clear();
    this.sentAt = this.aiAt = this.tableAt = 0;
  }

  protected lineUp(course: Course): void {
    if (this.host && !this.entry) {
      this.placing = true;
      this.party!.set({ seed: this.seed, finish: course.road.finish, grid: this.order() });
      this.placing = false;
    }
    super.lineUp(course);
    this.shownRules = this.ruleKey();
  }

  protected makeRace(course: Course): Race {
    return new Race(course, this.kind === 'duel', Math.max(0, this.grid.indexOf(this.me)), this.kind === 'rank' ? this.rules.limit : null);
  }

  protected makeField(race: Race, ground: Ground): PartyField | null {
    const { rules, grid, me } = this;
    this.cars = grid.length < 2 || !grid.includes(me) ? null : new PartyField(race, ground, defaultTuning(), {
      grid, me, host: this.host, level: rules.ai, seed: seedFromText(this.seed), crash: rules.crash, name: (id) => this.nameOf(id), tell: (peer, h) => this.party?.hit(peer, h),
    });
    return this.cars;
  }

  // ---- 출발
  /** 시작하기나 다시 하기를 눌렀다 */
  protected start(): void {
    if (this.waiting) this.settleGoal();
    const { party } = this;
    if (!party!.ready || (party!.others.length && !this.loaded)) return;
    party!.start();
  }

  private begin(s: Start): void {
    this.reset();
    this.entry = s;
    this.panel = null;
    const people = s.grid.filter((id) => id < AI_ID);
    this.names = new Map(s.grid.map((id) => [id, this.nameOf(id)]));
    this.judge = this.host ? new Judge(s.grid, people, this.kind === 'duel', this.kind === 'rank' ? this.rules.limit : null) : null;
    super.start();
  }

  // ---- 달리는 중
  step(dt: number, car: CarState, keys: CarInput): void {
    this.keys = keys;
    super.step(dt, car, keys);
  }

  update(f: Frame): void {
    if (this.together && !this.rows && !this.broken) this.sync(f);
    super.update(f);
    if (this.lingering) this.watch(f.now);
  }

  /** 물리 상태를 같이 쓰는 시계에 맞추고, 내가 계산하는 차들의 상태를 보낸다 */
  private sync(f: Frame): void {
    const { race, party, cars, car, entry } = this;
    if (!race || !party || !cars || !entry || race.phase === 'ready' || document.hidden) return;
    const time = party.shared(f.now) - f.behind * 1000;
    const since = (time - entry.at) / 1000;
    if (race.phase === 'countdown') race.left = Math.max(1e-6, -since);
    else {
      // 화면이 밀려서 늦게 계산했더라도 실제로 통과한 시각으로 겨룬다
      this.report(since - race.time);
      // 잠깐 멈췄던 화면이면 그동안 못 움직인 AI 를 이어서 계산한다
      if (this.host && car && since - race.time > HITCH) {
        cars.catchUp(since, car);
        this.report(since - race.time);
      }
      race.time = Math.max(0, since);
      this.progress(race.time);
    }
    if (this.rows) return;
    cars.away = false;
    for (const id of party.others) if (party.slow(id)) cars.setSlow(id);
    cars.sync(time);
    if (!car || f.now - this.sentAt < SEND_EVERY) return;
    this.sentAt = f.now;
    const withAi = this.host && f.now - this.aiAt >= AI_EVERY;
    if (withAi) this.aiAt = f.now;
    this.cast(time, car, withAi);
  }
  private cast(time: number, car: CarState, withAi: boolean): void {
    const { party, cars, entry } = this;
    for (const id of party!.others) if (entry!.grid.includes(id)) party!.cast(id, cars!.packet(id, time, car, this.keys, withAi));
  }

  /** 방장의 화면이 가려져 있는 동안에도 AI 는 계속 달린다. 내 차는 그 자리에 서 있는다 */
  private unseen(): void {
    const { race, party, cars, car, entry } = this;
    if (!document.hidden || !this.host || !this.together || this.rows || this.broken || !race || !party || !cars || !car || !entry) return;
    const time = party.shared();
    const since = (time - entry.at) / 1000;
    cars.away = true;
    if (race.phase === 'countdown') {
      race.left = Math.max(1e-6, -since);
      if (since > 0) race.phase = 'racing';
    } else {
      cars.catchUp(since, car);
      this.report(0);
      this.progress(race.time);
      if (this.rows) return;
    }
    cars.sync(time);
    this.cast(time, car, true);
  }

  /** 모든 차를 한 번씩 계산한 뒤마다 부른다. 여럿이면 시계를 맞출 때 한다 */
  protected settle(): void {
    if (this.together || !this.entry || this.rows) return;
    this.report(0);
    this.progress(this.race!.time);
  }

  /** 내가 계산하는 차가 통과했으면 모두에게 알린다. shift 는 이 컴퓨터의 계산이 밀린 시간 */
  private report(shift: number): void {
    const { race, cars } = this;
    const check = (id: number, racer: { finish: number | null }) => {
      if (racer.finish === null || this.times.has(id)) return;
      racer.finish += shift;
      this.party!.finish(id, racer.finish);
      this.crossed(id, racer.finish);
    };
    if (!race!.gaveUp) check(this.me, race!.me);
    if (this.host) for (const r of cars?.rivals ?? []) if (cars!.idOf(r) >= AI_ID) check(cars!.idOf(r), r.racer);
  }

  /** 차 한 대가 통과했다 */
  private crossed(id: number, time: number): void {
    if (!this.entry || this.rows || this.times.has(id)) return;
    this.times.set(id, time);
    this.judge?.finish(id, time);
    const racer = id === this.me ? this.race!.me : this.cars?.byId(id)?.racer;
    if (racer) racer.finish = time;
    if (this.kind !== 'rank') return;
    const place = 1 + [...this.times.values()].filter((t) => t < time).length;
    if (id !== this.me) this.say(`${place}위 ${this.nameOf(id)}, ${formatTime(time)}`);
    // 기다려 줄 사람이 없으면 바로 끝난다
    const waited = this.grid.some((id) => id < AI_ID && !this.times.has(id) && !this.gone.has(id));
    if (this.closingSaid || this.rules.limit === null || !waited) return;
    this.closingSaid = true;
    this.say(`1등이 들어왔어요. ${this.rules.limit}초 뒤에 끝나요`);
  }

  /** 끝날 때가 됐는지 본다. time 은 출발한 뒤의 시각(초) */
  private progress(time: number): void {
    const race = this.race!;
    const deadline = this.deadline;
    // 내가 못 들어간 채로 끝날 시각이 지났다
    if (race.phase === 'racing' && deadline !== null && time >= deadline && !this.lateSaid) {
      this.lateSaid = true;
      if (this.kind === 'rank') race.timeUp = true;
      race.phase = 'done';
      this.party!.late(deadline);
      this.judge?.late(this.me, deadline);
    }
    if (this.judge?.over(time)) {
      const { cars } = this;
      const { length } = race.course;
      this.party!.end(this.judge.rows((id) => length - (id === this.me ? race.me.dist : cars?.byId(id)?.racer.dist ?? 0)));
    }
  }
  private get deadline(): number | null {
    const first = Math.min(...this.times.values());
    if (first === Infinity) return null;
    return this.kind === 'duel' ? first : this.kind === 'rank' && this.rules.limit !== null ? first + this.rules.limit : null;
  }

  /** 순위가 정해졌다. 모두가 같은 표를 받는다 */
  private concluded(rows: Row[]): void {
    const { race, cars } = this;
    if (!this.entry || !race || this.rows) return;
    this.rows = rows;
    if (cars) cars.over = true;
    if (race.phase !== 'done') {
      if (this.kind === 'rank') race.timeUp = true;
      race.phase = 'done';
    }
    if (this.kind === 'duel') race.winner = rows[0]!.car === this.me ? race.me : cars?.byId(rows[0]!.car)?.racer ?? null;
    this.table = this.standing();
    this.refreshResult();
  }

  protected standing(): Standing[] {
    if (!this.listed || !this.entry) return [];
    const { race, rows, cars } = this;
    const list: Row[] = rows ?? this.grid.map((car): Row => {
      const racer = car === this.me ? race!.me : cars?.byId(car)?.racer;
      const time = this.times.get(car) ?? null;
      const out = car === this.me && race!.gaveUp ? 'gaveup' : this.gone.has(car) ? 'left' : null;
      return { car, time, gap: Math.max(0, race!.course.length - (racer?.dist ?? 0)), out };
    }).sort((a, b) => (a.time ?? Infinity) - (b.time ?? Infinity) || Number(a.out !== null) - Number(b.out !== null) || a.gap - b.gap || 0);
    return list.map((r, i) => ({
      place: i + 1, mine: r.car === this.me, name: r.car === this.me ? this.myName : this.nameOf(r.car),
      note: r.time !== null ? formatTime(r.time) : r.out === 'left' ? '나감' : r.out === 'gaveup' ? '포기' : gapText(r.gap),
    }));
  }
  private get myName(): string {
    return this.where === 'alone' ? '나' : `${this.nameOf(this.me)} (나)`;
  }

  giveUp(): void {
    const phase = this.race?.phase;
    if (phase !== 'racing' && phase !== 'countdown') return;
    super.giveUp();
    this.party?.giveUp();
    this.judge?.quit(this.me, 'gaveup');
    this.progress(this.race!.time);
  }

  respawn(): Pose | null {
    const pose = super.respawn();
    if (pose) this.cars?.jumped();
    return pose;
  }

  // ---- 통과한 뒤 남은 차 보기
  private watch(now: number): void {
    const { race, cars, ui } = this;
    if (!race || !cars) return;
    const running = cars.rivals.filter((r) => r.racer.finish === null);
    const person = (r: Rival) => Number(cars.idOf(r) < AI_ID);
    const next = running.sort((a, b) => person(b) - person(a) || b.racer.dist - a.racer.dist)[0] ?? null;
    // 보던 차가 아직 달리면 그대로 본다
    const busy = this.coming !== null && this.coming !== this.watching && this.coming.racer.finish === null;
    if (this.watching?.racer.finish !== null && next && !busy) {
      this.coming = next;
      this.comingAt = now;
    }
    if (!ui.result.shown) return;
    if (this.coming && this.coming !== this.watching && now - this.comingAt > LOOK) this.watching = this.coming;
    if (now - this.tableAt < RETABLE) return;
    this.tableAt = now;
    this.table = this.standing();
    const [title, note] = race.gaveUp ? this.gaveUpText(race) : this.resultText(race);
    ui.fillResult(title, note, this.table);
  }
  get focus(): Rival | null {
    return this.watching ?? super.focus;
  }
  get ahead(): { x: number; z: number } | null {
    return this.coming && this.coming !== this.watching ? this.coming.car : super.ahead;
  }
  shoot(...args: Parameters<Match['shoot']>): number {
    return this.watching ? 0 : super.shoot(...args);
  }
  protected get settled(): boolean {
    return this.rows !== null || this.broken || this.kind === 'rank';
  }

  // ---- 옵션
  /** 규칙을 바꾸고, 출발 자리와 화면을 거기에 맞춘다 */
  private change(next: Partial<Rules>): void {
    this.party!.set({ rules: { ...this.rules, ...next } });
  }

  /** 거리는 잇달아 바꿀 수 있으니, 멈춘 뒤에 자리를 찾는다 */
  private changeGoal(goal: number | null): void {
    clearTimeout(this.waiting);
    const wait = () => {
      this.waiting = window.setTimeout(() => {
        if (typing()) return wait(); // 적고 있는 칸을 지우지 않는다
        this.settleGoal();
        this.hands.onPlace(this.race!.slot);
        this.refresh();
      }, SETTLE);
    };
    wait();
    this.change({ goal });
    this.refresh();
  }
  private settleGoal(): void {
    clearTimeout(this.waiting);
    this.waiting = 0;
    const { course, ground } = this.hands.onGoal(this.rules.goal);
    this.ground = ground;
    this.lineUp(course);
  }

  private changeSeed(text: string): void {
    const seed = text.trim().slice(0, MAX_SEED);
    if (!seed) this.hands.onMap(true);
    else if (seed !== this.seed) this.hands.onSeed(seed);
  }

  private setPassword(text: string): void {
    this.password = text;
    if (this.door) this.door.password = text;
    this.party!.set({ secret: text !== '' });
    this.refresh();
  }
  private setLocked(on: boolean): void {
    this.door!.locked = on;
    this.party!.set({ locked: on });
  }

  /** 손님에게는 보기만 하는 줄로 나온다 */
  private options(): Option[] {
    const { rules, state } = this;
    const { length } = this.race!.course;
    const rank = this.kind === 'rank';
    const people = state.members.length;
    const rows: Option[] = [
      {
        name: '전체 차 수', value: `${rules.cars}대`, note: '사람과 AI 를 합친 수예요',
        step: (by) => this.change({ cars: Math.min(MAX_CARS, Math.max(people, rules.cars + by)) }),
      },
      { name: 'AI', value: rules.ai ? LEVELS[rules.ai].name : '없음', note: '남은 자리를 채워요', step: (by) => this.change({ ai: turn(AIS, rules.ai, by) }) },
      {
        name: '시드', value: this.seed, note: this.host ? '비우고 적용하면 새 랜덤 시드예요' : '', edit: { max: MAX_SEED, apply: (text) => this.changeSeed(text) },
        extra: { name: '랜덤', run: () => this.hands.onMap(true) },
      },
      {
        name: '결승점', value: rules.goal === null ? '' : String(rules.goal),
        note: this.waiting ? '알맞은 자리를 찾는 중이에요' : `실제 거리는 ${meters(length)}예요`,
        step: (by) => this.changeGoal(stepGoal(rules.goal, by, length)),
        edit: {
          max: 7, numeric: true, hint: '기본', unit: 'm',
          apply: (text) => { const goal = readGoal(text); if (goal !== undefined && goal !== rules.goal) this.changeGoal(goal); else this.showReady(); },
        },
        extra: { name: '기본', run: () => this.changeGoal(null) },
      },
      {
        name: '종료 시간', value: rules.limit === null ? '제한 없음' : `${rules.limit}초`, off: !rank,
        note: rank ? '1등이 들어온 뒤에 세요' : '3대 이상일 때만 써요', step: (by) => this.change({ limit: turn(LIMITS, rules.limit as typeof LIMITS[number], by) }),
      },
      { name: '차끼리 충돌', value: rules.crash ? '켜기' : '끄기', off: this.kind === 'solo', note: '', step: () => this.change({ crash: !rules.crash }) },
      {
        name: '출발 순서', value: ORDERS[rules.order], off: this.kind === 'solo',
        note: rules.order === 'reverse' && this.host && !this.last.length ? '첫 판은 참가 순으로 서요' : '',
        step: (by) => this.change({ order: turn(Object.keys(ORDERS) as Order[], rules.order, by) }),
      },
    ];
    if (this.where !== 'room') return [...rows, this.bansRow()];
    if (!this.host) return rows.map(({ name, value, note, off, edit }) => ({ name, value: edit?.unit ? (value ? `${meters(Number(value))}` : '기본') : value, note: note ?? '', off: !!off }));
    return [...rows, ...this.roomRows()];
  }

  /** 방장만 보는 줄 */
  private roomRows(): Option[] {
    const { state } = this;
    return [
      { ...passwordRow(this.password, (text) => this.setPassword(text)), extra: { name: '없애기', run: () => this.setPassword('') } },
      { name: '방 잠그기', value: state.locked ? '켜기' : '끄기', note: '잠그면 아무도 새로 들어올 수 없어요', step: () => this.setLocked(!state.locked) },
      { name: '방 링크', value: this.code, note: '바꾸면 전에 보낸 링크로는 들어올 수 없어요', extra: { name: '바꾸기', run: () => (this.room as OpenRoom).renew() } },
      ...state.members.filter((m) => m.id !== this.me).map((m): Option => ({
        name: m.name, value: m.away ? '자리 비움' : m.ready ? '준비됨' : '', note: '', extra: { name: '추방', run: () => this.open(m.id) },
      })),
      this.bansRow(),
    ];
  }

  // ---- 추방과 블랙리스트
  private bansRow(): Option {
    return { name: '블랙리스트', value: `${this.blacklist.all.length}개`, note: '추방한 사람을 보고 지울 수 있어요', extra: { name: '관리', run: () => this.open('bans') } };
  }
  private open(panel: 'bans' | number | null): void {
    this.panel = panel;
    this.panelNote = '';
    this.showReady(0);
  }

  private async kick(id: number): Promise<void> {
    this.open(null);
    const who = await this.party!.kick(id);
    if (who) this.blacklist.add({ name: who.name, at: Date.now(), id: who.id || null, ips: who.ips, memo: '' });
    this.refresh();
  }

  private showPanel(fresh: boolean): void {
    const back: Choice = { name: this.panel === 'bans' ? '돌아가기' : '취소', run: () => this.open(null) };
    if (this.panel !== 'bans') {
      const id = this.panel!;
      this.ui.openReady(`${this.nameOf(id)} 님을 추방할까요?`, '방에서 내보내고, 다시 못 들어오게 IP 주소와 브라우저 번호를 블랙리스트에 적어요', [back, { name: '추방하기', run: () => void this.kick(id) }], null, fresh ? 0 : null);
      return this.ui.showMap(false);
    }
    const redraw = (note = '') => { this.panelNote = note; this.showReady(); };
    const rows = this.blacklist.all.map((b: Ban): Option => ({
      name: b.name, value: b.memo, note: `${day.format(b.at)} · ${b.ips.join(', ') || 'IP 를 읽지 못해서 브라우저 번호로만 막아요'}`,
      edit: { max: MEMO_MAX, hint: '메모', apply: (text) => { this.blacklist.setMemo(b, text); redraw(); } },
      extra: { name: '제거', run: () => { this.blacklist.remove(b); redraw(`${b.name} 항목을 제거했어요`); } },
    }));
    this.ui.openReady('블랙리스트', this.panelNote || '내가 방장인 방에 들어올 수 없는 사람들이에요. 이 브라우저에만 저장해요', [back], null, fresh ? 0 : null, [{
      name: 'IP 추가', value: '', note: '예: 203.0.113.5. IPv6 는 앞부분이 같으면 같은 집으로 봐요',
      edit: { max: 45, hint: 'IP 주소', apply: (text) => redraw({ ok: 'IP 를 추가했어요', bad: 'IP 주소가 아니에요', same: '이미 있는 IP 예요' }[this.blacklist.addIp(text, Date.now())]) },
    }, ...rows]);
    this.ui.showMap(false);
  }

  // ---- 화면
  protected showReady(from: 0 | null = null): void {
    const key = this.shownWhere === this.where ? from : 0;
    this.shownWhere = this.where;
    this.stale = false;
    if (this.panel !== null) return this.showPanel(key === 0);
    const { where, host } = this;
    const main: Choice = { name: '메인으로', run: () => this.hands.onMain() };
    const out: Choice = { name: '나가기', run: () => this.hands.onMain() };
    let title = 'Custom Match';
    let about = '';
    let choices: Choice[] = [main];
    let options: Option[] = [];
    let at: number | null = key;
    if (where === 'alone') {
      about = {
        solo: '혼자 달리며 기록을 재요. Time Match 순위에는 저장하지 않아요',
        duel: 'AI 한 대와 겨뤄요. 먼저 들어오는 쪽이 이기고 끝나요',
        rank: `AI ${this.grid.length - 1}대와 순위를 겨뤄요`,
      }[this.kind];
      options = this.options();
      choices = [
        { name: '시작하기', run: () => this.start() },
        { name: '친구 부르기', run: () => { this.name = loadName(); this.where = 'name'; this.showReady(); } },
        main,
      ];
    } else if (where === 'name') {
      title = host ? '친구 부르기' : '친구의 방에 들어가기';
      about = host ? '방을 만들고 링크를 보내면 친구가 들어올 수 있어요' : '이름을 정하고 들어가요';
      options = [
        { name: '내 이름', value: this.name, note: `${NAME_MAX}글자까지예요`, edit: { max: NAME_MAX, hint: '익명', apply: (text) => { this.name = text; } } },
        ...(host ? [passwordRow(this.password, (text) => { this.password = text; })] : []),
      ];
      choices = [
        { name: host ? '방 만들기' : '참가하기', run: () => this.connect() },
        host ? { name: '뒤로', run: () => { this.where = 'alone'; this.password = ''; this.showReady(); } } : main,
      ];
    } else if (where === 'making') {
      about = host ? '방을 만드는 중이에요' : '방에 들어가는 중이에요';
    } else if (where === 'ask') {
      title = '비밀번호를 적어 주세요';
      about = askText(this.chances);
      const send = () => { if (this.password) this.visitor?.answer(this.password); };
      options = [passwordRow(this.password, (text) => { this.password = text; }, send)];
      at = -1; // 적는 줄부터 고른다
      choices = [{ name: '참가하기', run: send }, main];
    } else if (where === 'trouble') {
      [title, about] = this.trouble;
      choices = [{ name: host ? '다시 만들기' : '다시 참가하기', run: () => this.connect() }, main];
    } else {
      about = this.status();
      options = this.options();
      const mine = this.state.members.find((m) => m.id === this.me);
      const blocked = host ? !this.party!.ready || (this.party!.others.length > 0 && !this.loaded) : !this.loaded;
      choices = host ? [
        { name: '시작하기', blocked, run: () => this.start() },
        { name: '링크 복사', run: () => void this.ui.copy(roomLink('custom', this.code)) },
        out,
      ] : [
        mine?.ready ? { name: '준비 취소', run: () => this.party!.setReady(false) } : { name: '준비하기', blocked, run: () => { if (this.loaded) this.party!.setReady(true); } },
        out,
      ];
    }
    this.ui.openReady(title, about, choices, null, at, options);
    this.ui.friend(where !== 'alone');
    this.ui.ip(where === 'room' || where === 'name');
    // 손님은 방장의 맵을 받기 전까지 어떤 맵인지 모른다
    this.ui.showMap(where === 'room' || (host && where !== 'name'));
    document.querySelector<HTMLElement>('#friend-form')!.hidden = true;
    if (key === 0) document.querySelector('#friend-note')!.textContent = '';
    this.ui.people(where !== 'room' ? [] : this.state.members.map((m) => ({
      name: m.id === this.me ? `${m.name} (나)` : m.name,
      tags: [...(m.id === 0 ? ['방장'] : m.ready ? ['준비됨'] : []), ...(m.away ? ['자리 비움'] : [])],
    })), true);
  }
  private shownWhere: Where | null = null;

  private status(): string {
    const { state, host } = this;
    const rules = { solo: '혼자 달리며 기록을 재요', duel: '둘이 겨뤄요. 먼저 들어오는 쪽이 이기고 끝나요', rank: `${this.grid.length}대가 순위를 겨뤄요` }[this.kind];
    if (state.racing) return '레이스 중이에요. 다음 판부터 같이 달려요';
    if (!this.loaded) return '맵을 불러오는 중이에요';
    if (host) return `${rules}. ${state.members.length < 2 ? '링크를 복사해서 친구에게 보내 주세요' : this.party!.ready ? '모두 준비됐어요' : '친구가 준비하기를 기다리는 중이에요'}`;
    return `${rules}. ${state.members.find((m) => m.id === this.me)?.ready ? '방장이 시작하기를 기다리는 중이에요' : '준비하기를 누르면 방장이 시작할 수 있어요'}`;
  }

  // ---- 달리는 중과 결과의 글자
  protected noticeText(race: Race): string {
    const own = super.noticeText(race);
    if (own) return own;
    const quiet = this.together ? this.party!.others.find((id) => this.party!.silence(id) > 1500) : undefined;
    const closing = this.closing(race);
    if (closing !== null && closing <= HURRY) return `${Math.ceil(closing)}초 뒤에 끝나요`;
    if (quiet !== undefined && this.state.members.find((m) => m.id === quiet)?.away) return `${this.nameOf(quiet)} 님이 자리를 비웠어요`;
    return quiet === undefined ? '' : `${this.nameOf(quiet)} 님의 소식을 기다리는 중이에요`;
  }

  /** 끝날 때까지 남은 시간(초). 모르면 null */
  private closing(race: Race): number | null {
    const { deadline } = this;
    return this.kind !== 'rank' || deadline === null ? null : Math.max(0, deadline - race.time);
  }

  private waitText(race: Race): string {
    const closing = this.closing(race);
    return closing === null ? '남은 차들을 기다리는 중이에요' : `남은 차들을 기다리는 중이에요. ${Math.ceil(closing)}초 뒤에 끝나요`;
  }

  protected resultText(race: Race): [string, string] {
    const level = this.rules.ai && LEVELS[this.rules.ai].name;
    const alone = !this.together;
    if (this.kind === 'solo') return [formatTime(race.me.finish!), `${meters(race.course.length)}를 달렸어요`];
    if (this.kind === 'duel') {
      if (!this.rows) return ['', '상대의 답을 기다리는 중이에요'];
      const first = this.rows[0]!;
      const name = this.nameOf(first.car);
      if (first.car !== this.me) return [`${name} 승리`, alone ? `${level} 난이도의 상대가 먼저 들어왔어요` : '상대가 먼저 들어왔어요'];
      const why = first.time === null ? '상대가 포기했어요' : this.rows[1]!.out === 'left' ? `상대가 나갔어요. 기록 ${formatTime(first.time)}`
        : `${alone ? `${level} 난이도의 상대` : '상대'}보다 먼저 들어왔어요. 기록 ${formatTime(first.time)}`;
      return [alone ? '승리!' : `${name} (나) 승리`, why];
    }
    const mine = (this.rows || !this.table ? this.table ?? this.standing() : this.standing()).find((r) => r.mine)!;
    const title = `${mine.place}위`;
    if (!this.rows) return [title, this.waitText(race)];
    if (race.timeUp) return [title, `종료 시간이 됐어요. ${mine.note}`];
    return [title, alone && level ? `기록 ${mine.note}, ${level} 난이도예요` : `기록 ${mine.note}`];
  }

  protected gaveUpText(race: Race): [string, string] {
    if (this.broken) return [this.trouble[0], '순위 없이 끝났어요'];
    // 상대가 먼저 나간 뒤에 나도 포기했다
    if (this.kind === 'duel' && this.rows?.[0]!.car === this.me) return ['포기했어요', '상대가 나가서 승자 없이 끝났어요'];
    if (this.kind === 'duel' && this.rows) return [`${this.nameOf(this.rows[0]!.car)} 승리`, '내가 포기해서 상대가 이겼어요'];
    return this.rows ? super.gaveUpText(race) : ['포기했어요', this.waitText(race)];
  }

  protected resultChoices(): Choice[] {
    const main: Choice = { name: '메인으로', run: () => this.hands.onMain() };
    if (this.where === 'alone') return [
      { name: '다시 하기', run: () => { this.again = true; this.hands.onMap(false); } },
      { name: '옵션 바꾸기', run: () => this.hands.onMap(false) },
      main,
    ];
    if (this.where === 'trouble') return [{ name: '다시 참가하기', run: () => { this.where = 'name'; this.party = this.makeParty(this.state); this.hands.onMap(false); } }, main];
    const out: Choice = { name: '나가기', run: () => this.hands.onMain() };
    if (!this.rows) return [out];
    return [{ name: '방으로 돌아가기', run: () => (this.host ? this.hands.onMap(false) : this.hands.onSeed(this.state.seed)) }, out];
  }
}
