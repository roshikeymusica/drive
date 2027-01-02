import { DRIVERS, LEVELS, type Level } from '../config/ai';
import { defaultTuning } from '../config/tuning';
import { seedFromText } from '../core/random';
import { typing, type Choice, type Option } from '../ui/picker';
import type { Ground } from '../vehicle/physics';
import type { Course, Pose } from '../world/gen/course';
import { Field } from './field';
import { Match, type Handlers, type MatchUi } from './match';
import { Race, formatTime } from './race';
import { MAX_SEED } from './route';
import { LIMITS, MAX_CARS, ORDERS, aiCount, defaultRules, kindOf, lineUpOrder, readGoal, stepGoal, type Kind, type Order } from './rules';

const ME = '나';
const AIS: readonly (Level | null)[] = [null, 'easy', 'normal', 'hard'];
const SETTLE = 250; // 거리를 이만큼 더 바꾸지 않으면 결승선 자리를 찾는다 (ms)
const meters = (m: number) => `${Math.round(m).toLocaleString('ko-KR')} m`;

/** 목록에서 옆의 값. 끝에서는 반대쪽으로 돌아간다 */
function turn<T>(list: readonly T[], now: T, by: -1 | 1): T {
  return list[(list.indexOf(now) + by + list.length) % list.length]!;
}

/** 차 수, AI, 코스, 규칙을 정해서 달리는 레이스. 출발할 때의 차 수에 따라 규칙이 달라진다 */
export class CustomMatch extends Match {
  readonly id = 'custom';
  private readonly rules = defaultRules();
  /** 사람의 수. 친구와 하기 전까지는 나 혼자다 */
  private readonly people = 1;
  /** 이번 맵에서 몇 번째 판인지. 랜덤 출발 순서를 판마다 다르게 한다 */
  private round = 0;
  /** 지난 판의 순위 순서 */
  private last: string[] = [];
  /** 결승선 자리를 찾기를 기다리는 중 */
  private waiting = 0;

  constructor(ui: MatchUi, private readonly hands: Handlers) {
    super(ui, hands);
  }

  get distance(): number | null {
    return this.rules.goal;
  }
  private get kind(): Kind {
    return kindOf(this.people + aiCount(this.rules, this.people));
  }
  protected get ranked(): boolean {
    return this.kind !== 'solo';
  }
  protected get listed(): boolean {
    return this.kind === 'rank';
  }

  leave(): void {
    clearTimeout(this.waiting);
    this.waiting = 0;
    this.last = [];
    super.leave();
  }

  // ---- 맵과 출발 자리
  mapped(course: Course, seed: string, ground: Ground): Pose {
    this.remember();
    clearTimeout(this.waiting);
    this.waiting = 0;
    return super.mapped(course, seed, ground);
  }

  /** 지난 판의 순위를 기억한다 */
  private remember(): void {
    const { race } = this;
    if (race?.phase !== 'done') return;
    if (this.table?.length) this.last = this.table.map((r) => (r.mine ? ME : r.name));
    else if (race.winner) this.last = this.winner ? [this.winner.name, ME] : [ME, this.rivals[0]!.name];
  }

  /** 출발 자리 순서대로 세운 이름들 */
  private order(): string[] {
    const ids = [ME, ...DRIVERS.slice(0, aiCount(this.rules, this.people)).map((d) => d.name)];
    return lineUpOrder(this.rules.order, ids, seedFromText(this.seed), this.round, this.last);
  }

  protected makeRace(course: Course): Race {
    return new Race(course, this.kind === 'duel', this.order().indexOf(ME), this.kind === 'rank' ? this.rules.limit : null);
  }

  protected makeField(race: Race, ground: Ground): Field | null {
    const { rules, people } = this;
    const count = aiCount(rules, people);
    if (!count || !rules.ai) return null;
    const order = this.order();
    const slots = DRIVERS.slice(0, count).map((d) => order.indexOf(d.name));
    return new Field(race, ground, defaultTuning(), seedFromText(this.seed), rules.ai, count, { slots, crash: rules.crash });
  }

  protected start(): void {
    if (this.waiting) this.settleGoal();
    super.start();
    this.round++;
  }

  // ---- 옵션
  /** 규칙을 바꾸고, 출발 자리와 화면을 거기에 맞춘다 */
  private change(next: Partial<typeof this.rules>): void {
    Object.assign(this.rules, next);
    this.lineUp(this.race!.course);
    this.hands.onPlace(this.race!.slot);
    this.showReady();
  }

  /** 거리는 잇달아 바꿀 수 있으니, 멈춘 뒤에 자리를 찾는다 */
  private changeGoal(goal: number | null): void {
    this.rules.goal = goal;
    clearTimeout(this.waiting);
    const wait = () => {
      this.waiting = window.setTimeout(() => {
        if (typing()) return wait(); // 적고 있는 칸을 지우지 않는다
        this.settleGoal();
        this.showReady();
      }, SETTLE);
    };
    wait();
    this.showReady();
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

  private options(): Option[] {
    const { rules, people } = this;
    const { length } = this.race!.course;
    const rank = this.kind === 'rank';
    return [
      {
        name: '전체 차 수', value: `${rules.cars}대`, note: '사람과 AI 를 합친 수예요',
        step: (by) => this.change({ cars: Math.min(MAX_CARS, Math.max(people, rules.cars + by)) }),
      },
      { name: 'AI', value: rules.ai ? LEVELS[rules.ai].name : '없음', note: '남은 자리를 채워요', step: (by) => this.change({ ai: turn(AIS, rules.ai, by) }) },
      {
        name: '시드', value: this.seed, note: '비우고 적용하면 새 랜덤 시드예요', edit: { max: MAX_SEED, apply: (text) => this.changeSeed(text) },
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
        note: rules.order === 'reverse' && !this.last.length ? '첫 판은 참가 순으로 서요' : '',
        step: (by) => this.change({ order: turn(Object.keys(ORDERS) as Order[], rules.order, by) }),
      },
    ];
  }

  protected showReady(): void {
    const ai = aiCount(this.rules, this.people);
    const about = {
      solo: '혼자 달리며 기록을 재요. Time Match 순위에는 저장하지 않아요',
      duel: 'AI 한 대와 겨뤄요. 먼저 들어오는 쪽이 이기고 끝나요',
      rank: `AI ${ai}대와 순위를 겨뤄요`,
    }[this.kind];
    const choices: Choice[] = [{ name: '시작하기', run: () => this.start() }, { name: '메인으로', run: () => this.hands.onMain() }];
    this.ui.openReady('Custom Match', about, choices, null, null, this.options());
  }

  // ---- 달리는 중과 결과
  protected noticeText(race: Race): string {
    const own = super.noticeText(race);
    const { closing } = race;
    return own || closing === null ? own : `1등이 들어왔어요. ${Math.ceil(closing)}초 뒤에 끝나요`;
  }

  protected resultText(race: Race): [string, string] {
    const level = this.rules.ai && LEVELS[this.rules.ai].name;
    if (this.kind === 'solo') return [formatTime(race.me.finish!), `${meters(race.course.length)}를 달렸어요`];
    if (this.kind === 'duel') {
      const { winner } = this;
      return winner
        ? [`${winner.name} 승리`, `${level} 난이도의 상대가 먼저 들어왔어요`]
        : ['승리!', `${level} 난이도의 상대보다 먼저 들어왔어요. 기록 ${formatTime(race.me.finish!)}`];
    }
    // 끝난 뒤에도 차들은 계속 달리니 끝난 순간의 순위표를 본다
    const mine = this.table!.find((r) => r.mine)!;
    return [`${mine.place}위`, race.timeUp ? `종료 시간이 됐어요. ${mine.note}` : `기록 ${mine.note}, ${level} 난이도예요`];
  }

  protected gaveUpText(race: Race): [string, string] {
    return this.kind === 'duel' ? [`${this.winner!.name} 승리`, '내가 포기해서 상대가 이겼어요'] : super.gaveUpText(race);
  }

  protected resultChoices(): Choice[] {
    return [
      { name: '다시 하기', run: () => { this.again = true; this.hands.onMap(false); } },
      { name: '옵션 바꾸기', run: () => this.hands.onMap(false) },
      { name: '메인으로', run: () => this.hands.onMain() },
    ];
  }
}
