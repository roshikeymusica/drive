import { defaultTuning } from '../config/tuning';
import { isRoomCode, joinRoom, openRoom, type Room, type Trouble } from '../net/peer';
import { Door, TRIES, Visitor, type End, type Link } from '../net/door';
import { Session } from '../net/session';
import { FriendField } from '../net/friendField';
import { NAME_MAX, PASS_MAX, cleanPass } from '../net/wire';
import { browserId, loadName, saveName } from '../ui/me';
import type { Choice, Option } from '../ui/picker';
import { roomLink } from '../ui/seedBar';
import type { CarInput, CarState, Ground } from '../vehicle/physics';
import type { Course, Pose } from '../world/gen/course';
import { Match, type Handlers, type MatchUi } from './match';
import type { Frame } from './modes';
import { Race } from './race';

const SEND_EVERY = 14; // 1초에 60번쯤 (ms)
const TICK = 250;
const SLOW_NOTE = 5000; // 충돌을 껐다는 안내가 떠 있는 시간 (ms)

/** 방에 들어가지 못했거나 떨어진 까닭 */
export const TROUBLE: Record<Trouble | End, [string, string]> = {
  missing: ['방을 찾지 못했어요', '링크가 맞는지, 친구가 방을 열어 두었는지 확인해 주세요'],
  blocked: ['연결하지 못했어요', '중계 서버에 문제가 있거나 네트워크가 막혀 있을 수 있어요'],
  full: ['자리가 없어요', '이미 다른 사람이 들어와 있어요'],
  old: ['서로 버전이 달라요', '둘 다 새로고침한 뒤 다시 해 주세요'],
  locked: ['방이 잠겨 있어요', '방장에게 방을 열어 달라고 해 주세요'],
  tries: ['비밀번호를 여러 번 틀렸어요', '1분쯤 지난 뒤에 다시 해 주세요'],
  banned: ['이 방에는 들어갈 수 없어요', ''],
  left: ['친구가 나갔어요', '다시 하려면 친구에게 새 링크를 받아 주세요'],
  lost: ['상대와 연결이 끊겼어요', '친구에게 연결이 괜찮은지 물어봐 주세요'],
};

/** 비밀번호를 적는 줄 */
export const passwordRow = (value: string, apply: (text: string) => void, enter?: () => void): Option => ({
  name: '비밀번호', value, note: '다른 곳에서 쓰는 비밀번호는 쓰지 마세요',
  edit: { max: PASS_MAX, hint: enter ? '' : '없음', apply: (text) => apply(cleanPass(text)), ...(enter && { enter }) },
});
export const askText = (left: number): string => (left === TRIES ? '이 방에는 비밀번호가 있어요' : `비밀번호가 달라요. ${left}번 더 적을 수 있어요`);

/** 방에 들어가기까지의 화면. 레이스와 결과는 Match 가 맡는다 */
type Where = 'name' | 'making' | 'ask' | 'room' | 'trouble';

/** 친구와 겨루는 레이스. 방장이 맵과 출발을 정하고, 차는 각자 자기 것만 계산한다 */
export class FriendMatch extends Match {
  readonly id = 'duel';
  /** 메뉴를 열어도 멈추지 않는다 */
  readonly live = true;
  protected readonly ranked = true;
  protected readonly listed = false;
  private where: Where = 'name';
  /** 링크로 들어온 손님이면 그 방의 코드 */
  private invited: string | null = null;
  private code = '';
  private name = '';
  /** 방장이 정했거나 손님이 적은 비밀번호. 저장하지 않는다 */
  private password = '';
  /** 비밀번호를 적을 남은 기회 */
  private chances = TRIES;
  private room: Room | null = null;
  private door: Door | null = null;
  private visitor: Visitor | null = null;
  private session: Session | null = null;
  private friend: FriendField | null = null;
  private trouble: [string, string] = TROUBLE.blocked;
  private note = '';
  private loaded = false;
  private told = false;
  private timer = 0;
  private keys: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: true };
  /** 출발하는 시각 (같이 쓰는 시계, ms) */
  private at = 0;
  private sentAt = 0;
  private sentFinish = false;
  private slowAt: number | null = null;
  /** 승부가 난 까닭 */
  private end: 'finish' | 'giveup' | 'lost' = 'finish';
  private readonly input = document.querySelector<HTMLInputElement>('#friend-name')!;
  private readonly form = document.querySelector<HTMLElement>('#friend-form')!;
  private readonly line = document.querySelector<HTMLElement>('#friend-note')!;

  constructor(ui: MatchUi, private readonly hands: Handlers) {
    super(ui, hands);
    this.input.maxLength = NAME_MAX;
    // 이름을 적는 동안에는 게임 키가 먹지 않는다. Enter 는 아래 버튼으로 내려가기만 한다
    this.input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.code !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      this.form.closest('#ready')!.querySelector<HTMLElement>('.picks button')?.focus();
    });
    document.addEventListener('visibilitychange', () => {
      this.session?.setAway(document.hidden);
      this.judge();
    });
    addEventListener('pagehide', () => this.hangUp());
  }

  /** 들어오기 전에 부른다. code 가 있으면 그 방에 들어가고, 없으면 방을 만든다 */
  invite(code: string | null): void {
    this.invited = code;
    this.where = 'name';
    this.input.value = loadName();
  }

  leave(): void {
    super.leave();
    this.hangUp();
    this.password = '';
    this.ui.friend(false);
  }

  private hangUp(): void {
    clearInterval(this.timer);
    this.session?.leave();
    this.session = null;
    this.visitor?.leave();
    this.door?.close();
    this.visitor = this.door = null;
    this.room?.close();
    this.room = null;
    this.friend = null;
  }

  // ---- 방
  private connect(): void {
    this.name = saveName(this.input.value);
    this.hangUp();
    this.note = '';
    this.where = 'making';
    const onTrouble = (why: Trouble) => this.fail(why);
    this.timer = window.setInterval(() => {
      this.session?.tick();
      this.door?.tick();
      this.visitor?.tick();
    }, TICK);
    if (this.invited !== null && !isRoomCode(this.invited)) return this.fail('missing');
    if (this.invited !== null) {
      this.password = '';
      this.room = joinRoom('duel', this.invited, { onTrouble, onLink: (link) => { this.visitor = new Visitor(link, { name: this.name, id: browserId() }, {
        onAsk: (left) => {
          this.chances = left;
          this.password = '';
          this.where = 'ask';
          this.refresh();
        },
        onIn: (link) => { this.visitor = null; this.talk(link); },
        onEnd: (why) => this.fail(why),
      }); } });
    } else {
      // 비밀번호까지 맞힌 한 명만 들인다
      const door = this.door = new Door({
        full: () => !!this.session,
        admit: (link, who) => this.talk(link).welcome(who.name),
        onOld: () => { if (!this.session) { this.note = '친구와 버전이 달라요. 둘 다 새로고침한 뒤 다시 해 주세요'; this.refresh(); } },
      });
      door.password = this.password;
      this.room = openRoom('duel', { onTrouble, onLink: (link) => door.knock(link), onCode: (code) => { this.code = code; this.where = 'room'; this.refresh(); } });
    }
    this.refresh();
  }

  private talk(link: Link): Session {
    const session: Session = this.session = new Session(link, this.invited === null, { name: this.name, seed: this.seed }, {
      onOpen: (seed) => {
        this.note = '';
        this.told = false;
        this.where = 'room';
        if (document.hidden) session.setAway(true);
        if (seed !== null) this.hands.onSeed(seed);
        else {
          // 기다리던 방에 상대 차를 세운다
          if (this.race?.phase === 'ready') this.lineUp(this.race.course);
          this.tellReady();
        }
        this.refresh();
      },
      onMap: (seed) => this.hands.onSeed(seed),
      onReady: () => this.refresh(),
      onStart: (at) => { this.at = at; this.start(); },
      onHit: (h) => this.friend?.hit(h),
      onSnapshot: (s) => this.friend?.receive(s),
      onFinish: (time) => this.friendFinished(time),
      onBehind: () => { if (this.race?.me.finish !== null) this.win(); },
      onGiveUp: () => {
        const race = this.race;
        if (!race || race.winner || race.gaveUp || race.phase === 'ready') return;
        if (race.me.finish === null) this.end = 'giveup';
        race.phase = 'done';
        this.win();
      },
      onEnd: (why) => this.ended(why),
    });
    return session;
  }

  private fail(why: keyof typeof TROUBLE): void {
    this.trouble = TROUBLE[why];
    this.hangUp();
    this.where = 'trouble';
    this.refresh();
  }

  private ended(why: End): void {
    this.session = null;
    const race = this.race;
    if (race && race.phase !== 'ready') {
      if (!race.winner && !race.gaveUp) {
        this.end = 'lost';
        this.trouble = [TROUBLE[why][0], '승자 없이 끝났어요'];
        race.abort();
      }
      this.refreshResult();
      return;
    }
    if (this.invited !== null) return this.fail(why);
    // 방은 그대로 열려 있어서 친구가 같은 링크로 다시 들어올 수 있다
    this.note = '친구가 나갔어요. 같은 링크로 다시 들어올 수 있어요';
    if (race) this.lineUp(race.course);
    this.refresh();
  }

  private refresh(): void {
    if (this.race?.phase === 'ready') this.showReady();
  }

  protected showReady(): void {
    const { session } = this;
    const main: Choice = { name: '메인으로', run: () => this.hands.onMain() };
    const ai: Choice = { name: 'AI 상대로 하기', run: () => this.hands.onAi() };
    const guest = this.invited !== null;
    const safety = '아는 사람과만 하세요. 상대가 내 IP 주소를 알 수 있어요';
    let title = '친구와 하기';
    let about = safety;
    let choices: Choice[];
    let people: string[] = [];
    let options: Option[] = [];
    let at = 0;
    if (this.where === 'name') {
      if (!guest) options = [passwordRow(this.password, (text) => { this.password = text; this.refresh(); })];
      choices = [{ name: guest ? '참가하기' : '방 만들기', run: () => this.connect() }, guest ? main : { name: '뒤로', run: () => this.hands.onAi() }];
    } else if (this.where === 'making') {
      about = guest ? '방에 들어가는 중이에요' : '방을 만드는 중이에요';
      choices = [main];
    } else if (this.where === 'ask') {
      title = '비밀번호를 적어 주세요';
      about = askText(this.chances);
      const send = () => { if (this.password) this.visitor?.answer(this.password); };
      options = [passwordRow(this.password, (text) => { this.password = text; }, send)];
      at = -1; // 적는 줄부터 고른다
      choices = [{ name: '참가하기', run: send }, main];
    } else if (this.where === 'trouble') {
      [title, about] = this.trouble;
      choices = [{ name: guest ? '다시 참가하기' : '다시 만들기', run: () => this.connect() }, ai, main];
    } else {
      const open = session?.open;
      people = [`${this.name} (나)`, open ? session.peerName : '친구를 기다리는 중이에요'];
      const ready = !!open && this.told && session.peerSeed === this.seed;
      const status = this.note || (!open ? '링크를 복사해서 친구에게 보내 주세요'
        : !this.loaded ? '맵을 불러오는 중이에요'
          : !ready ? '친구가 준비하는 중이에요'
            : guest ? '방장이 시작하기를 기다리는 중이에요' : '둘 다 준비됐어요. 약 10km 를 달려 먼저 들어오는 쪽이 이겨요');
      title = '친구와 하기';
      about = open ? status : `${status}. ${safety}`;
      choices = guest ? [main] : [
        ...(ready ? [{ name: '시작하기', run: () => this.session?.start() }] : []),
        ...(open ? [{ name: '새 맵', run: () => this.newMap() }] : [{ name: '링크 복사', run: () => void this.ui.copy(roomLink('duel', this.code)) }]),
        main,
      ];
    }
    this.ui.openReady(title, about, choices, null, at, options);
    this.ui.friend(true);
    // 손님은 방장의 맵을 받기 전까지 어떤 맵인지 모른다
    this.ui.showMap(this.where === 'room' && (!guest || !!session?.open));
    this.form.hidden = this.where !== 'name';
    this.ui.people(people.map((name) => ({ name })));
    this.line.textContent = '';
  }

  private newMap(): void {
    this.hands.onMap(true);
  }

  // ---- 맵과 출발
  mapped(course: Course, seed: string, ground: Ground): Pose {
    this.loaded = this.told = false;
    const fresh = seed !== this.seed;
    const pose = super.mapped(course, seed, ground);
    if (this.session?.open && this.session.host && fresh) this.session.map(seed);
    return pose;
  }

  /** 맵을 다 불러왔다 */
  ready(): void {
    this.loaded = true;
    this.tellReady();
    this.refresh();
  }
  private tellReady(): void {
    if (!this.loaded || this.told || !this.session?.open || this.race?.phase !== 'ready') return;
    this.told = true;
    this.session.ready(this.seed);
  }

  protected makeRace(course: Course): Race {
    return new Race(course, true, this.invited === null ? 1 : 0);
  }

  protected makeField(race: Race, ground: Ground): FriendField | null {
    const { session } = this;
    this.friend = session?.open ? new FriendField(race, ground, defaultTuning(), session.peerName, (h) => session.hit(h)) : null;
    return this.friend;
  }

  protected start(): void {
    super.start();
    this.told = false;
    this.end = 'finish';
    this.sentFinish = false;
    this.sentAt = 0;
    this.slowAt = null;
  }

  // ---- 달리는 중
  step(dt: number, car: CarState, keys: CarInput): void {
    this.keys = keys;
    super.step(dt, car, keys);
  }

  update(f: Frame): void {
    this.sync(f);
    super.update(f);
  }

  /** 물리 상태를 같이 쓰는 시계에 맞추고, 내 차의 상태를 보낸다 */
  private sync(f: Frame): void {
    const { race, session, friend, car } = this;
    if (!race || !session || !friend || race.phase === 'ready') return;
    const time = session.shared(f.now) - f.behind * 1000;
    const since = (time - this.at) / 1000;
    if (race.phase === 'countdown') race.left = Math.max(1e-6, -since);
    else if (race.phase === 'racing') {
      race.time = Math.max(0, since);
      this.judge();
    } else if (race.me.finish !== null && !this.sentFinish && !race.gaveUp) {
      // 화면이 밀려서 늦게 계산했더라도 실제로 통과한 시각으로 겨룬다
      if (!race.winner) race.me.finish = since - (race.time - race.me.finish);
      this.sentFinish = true;
      session.finish(race.me.finish);
      this.judge();
    }
    if (session.slow && !friend.slow) {
      friend.slow = true;
      this.slowAt = f.now;
    }
    friend.sync(time);
    if (race.phase !== 'done' && car && f.now - this.sentAt >= SEND_EVERY) {
      this.sentAt = f.now;
      session.snapshot({ time, car, keys: this.keys, jump: friend.jump, ghost: friend.closed, seen: friend.seen, hitAt: friend.hitAt });
    }
  }

  respawn(): Pose | null {
    const pose = super.respawn();
    if (pose) this.friend?.jumped();
    return pose;
  }

  protected noticeText(race: Race): string {
    const own = super.noticeText(race);
    const { session } = this;
    if (own || !session) return own;
    if (session.away) return '상대가 자리를 비웠어요';
    if (this.slowAt !== null && performance.now() - this.slowAt < SLOW_NOTE) return '연결이 느려서 충돌을 껐어요';
    return session.silence > 1500 ? '상대의 소식을 기다리는 중이에요' : '';
  }

  // ---- 승부
  /** 내가 먼저 통과해도 친구의 답이 올 때까지는 승자를 정하지 않는다 */
  protected settle(): void {}
  protected get settled(): boolean {
    return !!this.race?.winner || this.end === 'lost';
  }

  private friendFinished(time: number): void {
    const { race, friend } = this;
    const racer = friend?.rivals[0]!.racer;
    if (!race || !racer || race.phase === 'ready' || race.phase === 'countdown' || racer.finish !== null) return;
    if (race.winner || race.gaveUp) return;
    racer.finish = time;
    this.judge();
  }

  /** 둘 다 통과했으면 기록을 비교한다. 똑같으면 양쪽에서 같은 답이 나오게 방장이 이긴다 */
  private judge(): void {
    const { race, friend, session } = this;
    const racer = friend?.rivals[0]!.racer;
    if (!race || !racer || race.winner || race.gaveUp || racer.finish === null) return;
    if (race.me.finish === null) {
      // 화면이 느리면 내 차의 계산이 그 시각까지 아직 안 갔을 수 있다. 다른 탭에 있을 때는 더 달리지 않으니 기다리지 않는다
      if (race.time < racer.finish && !document.hidden) return;
      session?.behind();
      race.winner = racer;
      race.phase = 'done';
      return;
    }
    if (!this.sentFinish) return;
    const gap = race.me.finish - racer.finish;
    race.winner = gap < 0 || (gap === 0 && session?.host) ? race.me : racer;
  }

  private win(): void {
    if (this.race && !this.race.winner && !this.race.gaveUp) this.race.winner = this.race.me;
  }

  giveUp(): void {
    const { race } = this;
    if (race?.phase !== 'racing' && race?.phase !== 'countdown') return;
    super.giveUp();
    this.end = 'giveup';
    this.session?.giveUp();
  }

  protected resultText(race: Race): [string, string] {
    if (!race.winner) return this.trouble;
    const { winner } = this;
    if (winner) return [`${winner.name} 승리`, '상대가 먼저 들어왔어요'];
    return [`${this.name} (나) 승리`, this.end === 'giveup' ? '상대가 포기했어요' : '상대보다 먼저 들어왔어요'];
  }
  protected gaveUpText(race: Race): [string, string] {
    return race.winner ? [`${this.winner!.name} 승리`, '내가 포기해서 상대가 이겼어요'] : this.trouble;
  }

  protected resultChoices(): Choice[] {
    const main: Choice = { name: '메인으로', run: () => this.hands.onMain() };
    const back: Choice = { name: '다시 하기', run: () => this.hands.onMap(false) };
    if (this.session) return this.session.host ? [back, { name: '새 맵', run: () => this.newMap() }, main] : [back, main];
    return [
      this.invited === null ? { name: '방으로 돌아가기', run: () => this.hands.onMap(false) }
        : { name: '다시 참가하기', run: () => { this.where = 'name'; this.hands.onMap(false); } },
      { name: 'AI 상대로 하기', run: () => this.hands.onAi() }, main,
    ];
  }
}
