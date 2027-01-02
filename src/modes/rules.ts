import type { Level } from '../config/ai';
import { RACE } from '../config/race';
import { hash } from '../core/random';

/** 출발 순서: 랜덤, 지난 판 역순, 참가 순 */
export type Order = 'random' | 'reverse' | 'join';

/** Custom Match 에서 방장이 정하는 것. 시드는 맵과 함께 따로 다닌다 */
export interface Rules {
  /** 사람과 AI 를 합친 차의 수 */
  cars: number;
  /** 남은 자리를 채우는 AI 의 난이도. null 이면 채우지 않는다 */
  ai: Level | null;
  /** 결승선까지의 거리(m). null 이면 기본 자리 */
  goal: number | null;
  /** 1등이 들어온 뒤 끝날 때까지의 시간(초). null 이면 제한 없음 */
  limit: number | null;
  /** 차끼리 부딪히는지 */
  crash: boolean;
  order: Order;
}

export const MAX_CARS = RACE.columns * RACE.rows;
export const LIMITS = [30, 60, 120, null] as const;
export const ORDERS: Record<Order, string> = { random: '랜덤', reverse: '지난 판 역순', join: '참가 순' };
export const defaultRules = (): Rules => ({ cars: MAX_CARS, ai: 'normal', goal: null, limit: 60, crash: true, order: 'random' });

/** 사람이 people 명일 때 들어가는 AI 의 수 */
export const aiCount = ({ ai, cars }: Rules, people: number): number => (ai === null ? 0 : Math.max(0, cars - people));

/** 출발할 때의 실제 차 수로 정하는 규칙. solo 는 Time Match, duel 은 Duel Match, rank 는 전체 순위 */
export type Kind = 'solo' | 'duel' | 'rank';
export const kindOf = (cars: number): Kind => (cars < 2 ? 'solo' : cars === 2 ? 'duel' : 'rank');

/** 적어 넣은 거리를 고를 수 있는 값으로. 비었으면 기본(null), 숫자가 아니면 undefined */
export function readGoal(text: string): number | null | undefined {
  const digits = text.replace(/[\s,]|m$/gi, '');
  if (!digits) return null;
  if (!/^\d+(\.\d+)?$/.test(digits)) return undefined;
  return Math.round(Math.min(RACE.goal.max, Math.max(RACE.goal.min, Number(digits))));
}

/** 버튼 한 번에 바뀌는 거리. now 는 지금 결승선까지의 실제 거리 */
export function stepGoal(goal: number | null, by: -1 | 1, now: number): number {
  const { min, max, step } = RACE.goal;
  const from = (goal ?? now) / step;
  return Math.min(max, Math.max(min, (by > 0 ? Math.floor(from + 1e-6) + 1 : Math.ceil(from - 1e-6) - 1) * step));
}

/**
 * 출발 자리 순서(0번이 맨 앞)대로 세운 참가자들. ids 는 들어온 순서, last 는 지난 판의 순위 순서다.
 * 지난 판에 없던 차는 역순에서 맨 뒤에 선다.
 */
export function lineUpOrder(order: Order, ids: readonly string[], seed: number, round: number, last: readonly string[]): string[] {
  if (order === 'random') {
    const at = new Map(ids.map((id, i) => [id, hash(seed, round, i, 907)]));
    return [...ids].sort((a, b) => at.get(a)! - at.get(b)!);
  }
  if (order === 'join') return [...ids];
  const back = [...last].reverse().filter((id) => ids.includes(id));
  return [...back, ...ids.filter((id) => !back.includes(id))];
}
