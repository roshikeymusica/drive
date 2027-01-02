import { AI, LEVELS, type Level } from '../config/ai';
import { RACE } from '../config/race';
import type { Tuning } from '../config/tuning';
import { DEG, clamp, lerp, wrapAngle } from '../core/math';
import { BoostPlan, padCosts } from './boostPlan';
import { hash } from '../core/random';
import type { CarInput, CarState } from '../vehicle/physics';
import { SKIES } from '../world/gen/weather';
import type { Racer } from './race';
import type { Track } from './track';

/** 다른 차를 볼 때 필요한 것: 길을 따라 간 거리, 왼쪽으로 떨어진 거리, 길 방향 속도 */
export interface Seen { s: number; d: number; v: number }

const BRAKE = 18; // 이만큼 줄일 수 있다고 보고 미리 밟는다 (m/s²)
const SIDE = 2.5; // 옆으로 이만큼 떨어지면 안 닿는다
const LONG = 4.6; // 차 길이에 조금 더한 것
const HOLD = 10.4; // 드리프트 중에 버티는 미끄럼 각도. 바가 차는 각도(RACE.boost.minSlip)보다 조금 크다
const SHARP = 14; // 바를 채울 수 없을 때는 이만큼 도는 커브에서만 미끄러진다 (m/s²)
const ALONE = 12; // 앞뒤로 이만큼 비어 있어야 레이싱 라인으로 달린다
const PAD_WORTH = 0.3; // 이보다 많이 잃는 발판은 노리지 않는다 (초)
const PAD_SIGHT = 320; // 충전 발판을 보고 노리기 시작하는 거리
const MILD = 7; // 바가 거의 찼을 때 드리프트하는 완만한 커브

/** 차마다 다른 성격. 시드로 정해진다 */
export interface Character {
  skill: number;
  /** 좋아하는 차로 */
  lane: number;
  /** 좁은 틈에도 끼어드는 정도 0..1 */
  bold: number;
  slip: number;
}

/**
 * AI 운전사. 플레이어처럼 누를 키(CarInput)만 정하고, 차를 직접 움직이지 않는다.
 * 플레이어도 다른 AI 와 똑같은 차 한 대로만 본다.
 */
export class Driver {
  readonly is: Character;
  /** 따라가려는 선. 길 중심에서 왼쪽으로 */
  private line: number;
  private goal: number;
  private hold = 0;
  /** 충전 발판 쪽으로 가는 정도 0..1 */
  private chase = 0;
  private chasing = false;
  private corner = 0;
  private entering = 0;
  /** 지금 레이싱 라인을 따라가는 정도 0..1. 주변에 차가 있으면 차로로 돌아간다 */
  private racing = 0;
  private readonly plan: BoostPlan;
  /** 발판마다 노리면 잃는 시간 */
  private readonly costs: readonly number[];
  /** 이 날씨의 조작감과, 드리프트로 커브를 돌 때 쓰는 접지. 물리와 같은 비율로 줄인다 */
  private readonly t: Tuning;
  private readonly slide: number;
  private readonly grip: number;
  /** 부스트를 쓸 수 있는데 아직 안 쓰고 있는 시간. 음수면 이번 기회는 놓친다 */
  private wait = 0;
  private decided = -1;
  private delay = 0;
  private miss = false;
  private keys: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: false, boost: false };

  constructor(
    private readonly seed: number, private readonly id: number, private readonly level: Level,
    private readonly track: Track, t: Tuning, d: number,
  ) {
    const { skill, slip } = LEVELS[level];
    const r = (salt: number) => hash(seed, id, salt, 901);
    this.is = {
      skill: lerp(skill[0], skill[1], r(1)),
      lane: AI.lanes[Math.floor(r(2) * 5)]!, // 맨 왼쪽 차로는 추월할 때만
      bold: r(3),
      slip: lerp(slip[0], slip[1], r(4)),
    };
    this.line = this.goal = d;
    const { grip } = SKIES[track.course.road.weather.sky];
    this.grip = grip;
    this.t = { ...t, corneringGrip: t.corneringGrip * grip, driftTurn: t.driftTurn * grip };
    this.slide = LEVELS[level].slide * grip;
    this.plan = new BoostPlan(track, this.t, this.slide * this.is.skill, LEVELS[level].drift * grip, LEVELS[level].racingLine);
    this.costs = padCosts(track, this.t, this.slide * this.is.skill, this.t.corneringGrip * this.is.skill);
  }

  /** 복귀한 뒤에는 그 자리의 차로부터 다시 시작한다 */
  reset(d: number): void {
    this.line = this.goal = d;
    this.hold = 1;
    this.racing = 0;
    this.entering = 0;
  }

  /** dt 는 지난번에 생각한 뒤 지난 시간 */
  think(dt: number, car: CarState, me: Seen, others: readonly Seen[], racer: Racer): CarInput {
    const { track, t } = this;
    const v = Math.hypot(car.vx, car.vz);
    this.corner = track.cornerAfter(me.s, this.corner);

    const { racingLine } = LEVELS[this.level];
    const clear = racingLine > 0 && !others.some((o) => {
      const gap = o.s - me.s;
      return Math.abs(gap) < ALONE || (gap > 0 && gap - LONG < (v - o.v) * 2);
    });
    this.racing = clamp(this.racing + (clear ? dt : -dt) * 0.8, 0, racingLine);
    if (clear) {
      // 차로로 돌아가야 할 때 지금 있는 곳에서 이어 가도록 맞춰 둔다
      this.line = me.d;
      this.goal = AI.lanes.reduce((a, b) => (Math.abs(b - me.d) < Math.abs(a - me.d) ? b : a));
    } else this.chooseLane(dt, me, others, v);
    this.padAhead(dt, car, me, others, racer, v);
    /** 레이싱 라인을 얼마나 따르는지. 발판을 노릴 때는 발판을 지나는 선을 탄다 */
    const follow = lerp(this.racing, 1, this.chase);
    const ideal = (s: number) => {
      const free = track.racingLine(s);
      if (this.chase === 0) return free;
      const via = track.racingLine(s, true);
      return { side: lerp(free.side, via.side, this.chase), bend: lerp(free.bend, via.bend, this.chase) };
    };
    /** 앞으로 지나갈 자리와, 그 선의 곡률 */
    const path = (s: number) => track.inside(s, lerp(this.line, ideal(s).side, follow), 12);
    const bend = (s: number) => {
      const k = track.curvature(s);
      const lane = k / (1 - k * this.line);
      return follow > 0 ? lerp(lane, ideal(s).bend, follow) : lane;
    };

    // ---- 드리프트: 바가 찰 만큼 도는 커브면 완만해도 시작하고, 옆에 차가 있으면 하지 않는다
    const beside = others.some((o) => Math.abs(o.s - me.s) < 7 && Math.abs(o.d - me.d) < 3.6);
    // 길에 서 있거나 아주 느린 차가 앞에 있으면 미끄러지지 않고 조심해서 지나간다
    const hazard = others.some((o) => o.s > me.s - 2 && o.s - me.s < 150 && o.v < v * 0.5 && v - o.v > 12);
    // 발판은 벽 가까이에 있어서, 노릴 때는 미끄러지지 않고 돈다
    const steady = this.chase > 0.3;
    const sliding = car.driftAmount > 0.5 || this.entering > 0;
    const turnNow = bend(me.s + v * 0.2);
    const turnSoon = bend(me.s + v * 0.7);
    const { drift } = LEVELS[this.level];
    const side = Math.sign(turnNow);
    // 거의 다 찼으면 완만한 커브에서도 마저 채운다. 가득 찼거나 쓰는 중이면 더 모을 수 없으니, 빨리 도는 데 필요한 급커브에서만 미끄러진다
    const full = car.boost > 0.6 || racer.boost.charge >= 1;
    // 접지가 줄면 커브를 그만큼 살살 도니, 드리프트를 시작하는 기준도 같이 낮춘다
    const need = this.grip * (full ? Math.max(drift, SHARP) : racer.boost.charge > 0.7 ? Math.min(drift, MILD) : drift);
    if (!car.drifting && this.entering <= 0 && turnSoon * side * v * v > need * 0.8 && !beside && !hazard && !steady && car.paved && car.scrape === 0
      && v > RACE.boost.minSpeed && Math.abs(turnNow) * v * v > need) this.entering = 0.5;
    if (this.entering > 0) this.entering = car.drifting && Math.abs(car.slip) > 9 * DEG ? 0 : this.entering - dt;

    // ---- 핸들: 앞쪽 선 위의 목표점을 향한다
    const look = sliding ? 7 + v * 0.38 : 8 + v * 0.45;
    const aim = track.course.spot(me.s + look, path(me.s + look));
    const way = Math.atan2(aim.x - car.x, aim.z - car.z);
    const far = Math.hypot(aim.x - car.x, aim.z - car.z);
    let steer: number;
    if (sliding) {
      // 미끄러지는 중에는 차 머리가 아니라 실제로 가는 방향을 돌린다
      const angle = wrapAngle(way - Math.atan2(car.vx, car.vz));
      const pull = (2 * Math.sin(clamp(angle, -1.2, 1.2)) * v * v) / far;
      const slip = Math.asin(clamp((pull / t.driftTurn) * Math.sin(t.driftAngle * DEG), -0.68, 0.68));
      const powered = this.entering > 0 ? 1 : lerp(t.driftCoastAngle, 1, this.keys.throttle);
      steer = clamp(slip / (t.driftAngle * DEG * powered), -1, 1);
      // 커브가 끝나면 핸들을 풀어야 드리프트가 끝난다
      const on = bend(me.s + v * 0.25) * v * v;
      if (this.entering > 0) steer = side * Math.max(Math.abs(steer), 0.35);
      else if (Math.abs(on) < need * 0.9) steer = clamp(steer, -0.13, 0.13);
      // 바가 차는 각도 아래로 펴지지 않게 버틴다. 안쪽으로 너무 파고들면 놓아준다
      else if (!full && (me.d - path(me.s)) * Math.sign(on) < 1.5) steer = Math.sign(on) * Math.max(steer * Math.sign(on), HOLD / (t.driftAngle * powered));
    } else {
      const angle = wrapAngle(way - car.heading);
      const want = (2 * Math.sin(clamp(angle, -1.5, 1.5)) * v) / far;
      const most = Math.min((v / 2.6) * Math.tan(t.steerLowAngle * DEG), t.corneringGrip / Math.max(v, 3), t.maxYawRate);
      steer = clamp(want / Math.max(most, 0.05), -1, 1);
    }

    // ---- 속도: 앞쪽 커브마다, 거기서 낼 수 있는 속도로 지금부터 줄일 수 있는지 본다
    let limit = Infinity;
    // 드리프트하면 그냥 돌 때보다 빠르게 돌 수 있다. 미끄러질 수 없을 때는 그만큼 줄인다
    const grip = (beside || hazard || steady ? t.corneringGrip : this.slide) * this.is.skill;
    // 가끔 커브를 잘못 보고 조금 빠르게 들어간다
    const wrong = hash(this.seed, this.id, this.corner, 902) < this.is.slip ? 1.35 : 1;
    for (let a = 0; a < 230; a += 10) {
      const k = Math.abs(bend(me.s + a));
      if (k < 1e-4) continue;
      limit = Math.min(limit, Math.sqrt((grip * wrong) / k + 2 * BRAKE * Math.max(0, a - v * 0.1)));
    }
    // 앞이 막혀 있으면 앞차에 맞춘다. 미끄러지는 차는 옆으로 더 넓게 쓸고 지나간다
    const wide = SIDE + car.driftAmount * 1.3;
    for (const o of others) {
      const gap = o.s - me.s - LONG;
      if (gap < -1 || gap > 140 || (Math.abs(o.d - me.d) > wide && Math.abs(o.d - this.line) > wide * 0.8)) {
        // 비켜 가는 길이라도 서 있는 차 옆은 속도를 줄여 지난다
        if (gap > -LONG * 2 && gap < 140 && o.v < 10 && Math.abs(o.d - me.d) < 5.5) limit = Math.min(limit, Math.sqrt(38 ** 2 + 2 * BRAKE * 0.8 * Math.max(0, gap - 10)));
        continue;
      }
      // 서 있는 차 뒤에는 옆으로 빠져나갈 자리를 남기고 멈춘다
      const keep = 1.5 + clamp(10 - o.v, 0, 10) * 0.6;
      const room = Math.max(0, gap - keep - v * 0.04 * (1 - this.is.bold * 0.6));
      const leaving = Math.abs(this.goal - me.d) > 1 && Math.abs(o.d - this.goal) > SIDE && gap > 0.8;
      limit = Math.min(limit, Math.max(leaving ? 6 : 0, Math.sqrt(Math.max(o.v, 0) ** 2 + 2 * BRAKE * 0.8 * room)));
    }
    if (racer.finish !== null) limit = Math.min(limit, 40, Math.sqrt(2 * 6 * Math.max(0, track.course.length + 1800 - me.s)));

    this.keys = {
      throttle: v < limit - 0.5 ? 1 : 0,
      brake: v > limit + 1 ? 1 : 0,
      steer,
      handbrake: this.entering > 0 && !car.drifting, // 미끄러지기 시작하면 바로 놓아야 속도를 덜 잃는다
      boost: racer.finish === null && this.wantsBoost(dt, car, me, racer, v, v < limit - 0.5),
    };
    return this.keys;
  }

  /** 충전 발판을 노릴지 정한다. 바가 덜 찼고 그쪽이 비어 있을 때만 간다. 쉬움 난이도는 가끔 지나친다 */
  private padAhead(dt: number, car: CarState, me: Seen, others: readonly Seen[], racer: Racer, v: number): void {
    const { pads } = this.track.course;
    const i = pads.findIndex((p) => p.s > me.s - 5);
    const pad = pads[i];
    const far = pad ? pad.s - me.s : Infinity;
    let go = false;
    if (pad && far < PAD_SIGHT && this.wantsPad(i, racer, car)) {
      const way = this.track.racingLine(me.s + 15, true).side;
      const lo = Math.min(me.d, way, pad.d) - SIDE;
      const hi = Math.max(me.d, way, pad.d) + SIDE;
      go = !others.some((o) => {
        const gap = o.s - me.s;
        // 발판까지 가는 길에 훨씬 느린 차가 있으면 그 차를 피하는 것이 먼저다
        return (gap > 0 && gap < far + 30 && v - o.v > 12) || (gap > -LONG * 2 && gap < 30 && o.d > lo && o.d < hi);
      });
      // 가까이 와서야 마음을 바꾸면 급하게 꺾게 된다
      if (this.chase === 0 && far < PAD_SIGHT * 0.5) go = false;
    }
    if (this.chasing && !go) this.line = me.d; // 지금 있는 곳에서 이어 간다
    this.chasing = go;
    this.chase = clamp(this.chase + dt * (go ? 0.8 : -2), 0, 1);
  }

  private wantsPad(i: number, racer: Racer, car: CarState): boolean {
    return racer.finish === null && car.boost === 0 && racer.boost.charge < 1 && !racer.taken.has(i) && this.costs[i]! < PAD_WORTH
      && hash(this.seed, this.id, i, 906) >= LEVELS[this.level].boostMiss;
  }

  /** 지금 쓰는 것이 조금 뒤에 쓰는 것보다 이득일 때 쓴다. 쉬움 난이도는 늦거나 놓친다 */
  private wantsBoost(dt: number, car: CarState, me: Seen, racer: Racer, v: number, open: boolean): boolean {
    if (car.boost > 0 || racer.boost.charge < 1) {
      this.wait = 0;
      return false;
    }
    const { boostDelay, boostMiss, foresight } = LEVELS[this.level];
    // 급커브와 급커브 사이가 기회 한 번이다
    if (this.decided !== this.corner) {
      this.decided = this.corner;
      this.delay = lerp(boostDelay[0], boostDelay[1], hash(this.seed, this.id, this.corner, 903));
      this.miss = hash(this.seed, this.id, this.corner, 904) < boostMiss;
    }
    this.wait += dt;
    if (this.miss || this.wait < this.delay || !open) return false;
    return this.plan.now(me.s, v, foresight);
  }

  /** 빈 차로를 골라 목표를 서서히 옮긴다 */
  private chooseLane(dt: number, me: Seen, others: readonly Seen[], v: number): void {
    this.hold -= dt;
    // 부딪혀 밀려났으면 지금 있는 곳에서 다시 시작한다
    if (Math.abs(this.line - me.d) > 5) this.line = me.d;
    const ahead = (this.track.curvature(me.s + 60) + this.track.curvature(me.s + 130)) * 60;
    const margin = lerp(9, 4, this.is.bold);
    let best = this.goal;
    let least = Infinity;
    /** 공사 구간에서 막히는 차로. 가까울수록 크게 피하고, 아직 멀면 바로 앞에 서 있는 차부터 피한다 */
    const shut = (lane: number) => [30, 30, 18, 12, 8].find((_, t) => Math.abs(this.track.inside(me.s + v * t, lane, v) - lane) > 0.5) ?? 0;
    for (const lane of AI.lanes) {
      const staying = Math.abs(lane - this.goal) < 1;
      let cost = Math.abs(lane - this.is.lane) * 0.06 + Math.abs(lane - me.d) * 0.1 - clamp(ahead, -1, 1) * lane * 0.05 * this.is.skill;
      for (const o of others) {
        const gap = o.s - me.s;
        const lo = Math.min(me.d, lane) - SIDE;
        const hi = Math.max(me.d, lane) + SIDE;
        const inWay = Math.abs(o.d - lane) < SIDE;
        // 옆에 나란한 차나 뒤에서 금방 따라잡을 차가 있으면 들어가지 않는다
        if (!staying && o.d > lo && o.d < hi && gap < LONG + margin * 0.4 && gap > -LONG - margin * 0.4 - Math.max(0, o.v - v) * 0.8) cost += 100;
        // 앞차의 앞을 가로지르기에는 너무 가깝다
        if (!staying && !inWay && gap > 0 && o.d > lo + SIDE && o.d < hi - SIDE && gap < (v - o.v) * (Math.abs(lane - me.d) / 5 + 0.5) + LONG) cost += 50;
        if (inWay && gap > 0 && gap < 150) {
          const closing = v - o.v;
          if (gap < 25) cost += 1.5 * (1 - gap / 25);
          if (closing > 0.5) cost += 6 * clamp(1 - (gap - LONG) / (closing * 5 + 8), 0, 1);
          // 서 있는 차가 있는 차로로는 다른 차를 조금 피하려고 들어가지 않는다
          if (o.v < v * 0.5 && closing > 12) cost += 20;
          // 서 있는 차 뒤에 같이 멈춰 섰으면 그 차로에서 나온다
          if (o.v < 3 && v < 15 && gap < 30) cost += 20;
        }
      }
      cost += shut(lane);
      if (staying) cost -= 0.35;
      if (cost < least) {
        least = cost;
        best = lane;
      }
    }
    if (best !== this.goal && this.hold <= 0) {
      this.goal = best;
      this.hold = lerp(1.6, 0.7, this.is.bold);
    }
    // 빠를수록 옆으로 옮겨 가는 데도 앞으로 더 간다
    const rate = clamp(v * 0.1, 2, 5) * dt;
    this.line += clamp(this.goal - this.line, -rate, rate);
  }
}
