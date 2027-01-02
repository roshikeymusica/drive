import { LEVELS } from '../config/ai';
import { RACE } from '../config/race';
import { LIMITS, MAX_CARS, ORDERS, type Rules } from '../modes/rules';
import type { Beat } from './pulse';
import { CAR_SIZE, TIME, cleanName, cleanPass, flagsOf, getCar, isSeed, num, putCar, readHit, type Hit, type Moment } from './wire';

/** Custom Match 에서 주고받는 말. 사람은 들어온 순서대로 번호를 받고(방을 만든 사람은 0), AI 는 AI_ID 부터다 */
export const AI_ID = 100;

export interface Member {
  id: number;
  name: string;
  ready: boolean;
  /** 다른 탭이나 앱에 가 있는지 */
  away: boolean;
}

/** 방의 모든 것. 방장이 바꾸고, 바뀔 때마다 통째로 보낸다 */
export interface RoomState {
  /** 지금 방장의 번호 */
  host: number;
  /** 방장이 바뀐 횟수 */
  term: number;
  /** 다음에 들어올 사람의 번호. 새 방장이 이어받아서 번호가 겹치지 않는다 */
  next: number;
  /** 들어온 순서대로 */
  members: Member[];
  rules: Rules;
  seed: string;
  /** 결승선의 z. null 이면 기본 자리 */
  finish: number | null;
  /** 출발 자리 순서대로 적은 차의 번호 */
  grid: number[];
  /** 레이스에 영향을 주는 옵션이 바뀔 때마다 는다. 그 전에 누른 준비는 무효다 */
  rev: number;
  locked: boolean;
  /** 비밀번호가 있는지. 비밀번호 자체는 보내지 않는다 */
  secret: boolean;
  /** 레이스 중인지 */
  racing: boolean;
}

/** 끝난 뒤의 순위표 한 줄. gap 은 못 들어온 차의 남은 거리(m) */
/** left: 나감, lost: 소식이 끊김, kicked: 추방됨 */
export type Gone = 'left' | 'lost' | 'kicked';
export interface Row { car: number; time: number | null; gap: number; out: null | 'gaveup' | 'left' }
export interface Start { at: number; round: number; grid: number[] }
export interface Knock extends Hit { to: number; from: number }

export type PartyMsg = Beat
  | { t: 'room'; you: number; state: RoomState }
  | { t: 'gone'; who: number; why: Gone }
  | { t: 'ready'; on: boolean; rev: number }
  | { t: 'away'; on: boolean }
  | { t: 'start' } & Start
  | { t: 'finish'; car: number; time: number }
  /** 레이스 시각 at 이 지나도록 통과하지 못했다 */
  | { t: 'late'; at: number }
  /** close: 나는 방에서 떨어져 나가지만 방장을 넘기는 것은 아니다 */
  | { t: 'giveup' | 'slow' | 'bye' | 'close' }
  /** 방장이 나가면서 다음 방장에게만 보낸다 */
  | { t: 'heir'; password: string }
  /** host 가 없어졌다. 나는 pick 이 이어받는 것이 맞다고 보고, agree 도 host 가 없어졌다고 했다 */
  | { t: 'orphan'; host: number; pick: number; agree: number[] }
  /** 사람끼리 처음 만났을 때. 추방된 사람을 방장이 바뀐 뒤에도 알아볼 때 쓴다 */
  | { t: 'hi'; id: string }
  /** 직접 잇는 데 쓰는 연결 정보. n 은 몇 번째 시도인지 */
  | { t: 'signal'; n: number; data: string }
  /** 직접 이어지지 않은 쌍의 말을 방장이 전한다. 방장에게 보낼 때의 who 는 받을 사람, 방장이 보낼 때는 보낸 사람 */
  | { t: 'relay'; who: number; body: string }
  | { t: 'end'; rows: Row[] }
  | Knock;

const int = (v: unknown, lo: number, hi: number): v is number => num(v, lo, hi) && Number.isInteger(v);
const isId = (v: unknown): v is number => int(v, 0, 255);
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => typeof v === 'object' && v !== null;

/** 모두 읽을 수 있을 때만 돌려준다 */
function list<T>(v: unknown, read: (x: unknown) => T | null, max = MAX_CARS): T[] | null {
  if (!Array.isArray(v) || v.length > max) return null;
  const out = v.map(read);
  return out.includes(null) ? null : out as T[];
}
function ids(v: unknown): number[] | null {
  const out = list(v, (x) => (isId(x) ? x : null));
  return out && new Set(out).size === out.length ? out : null;
}

function readRules(r: unknown): Rules | null {
  if (!isRaw(r)) return null;
  const { cars, ai, goal, limit, crash, order } = r;
  if (!int(cars, 1, MAX_CARS) || !(ai === null || (typeof ai === 'string' && Object.hasOwn(LEVELS, ai)))) return null;
  if (!(goal === null || num(goal, RACE.goal.min, RACE.goal.max)) || !(LIMITS as readonly unknown[]).includes(limit)) return null;
  if (!isBool(crash) || typeof order !== 'string' || !Object.hasOwn(ORDERS, order)) return null;
  return { cars, ai, goal, limit, crash, order } as Rules;
}

function readState(s: unknown): RoomState | null {
  if (!isRaw(s)) return null;
  const members = list(s.members, (m) => (isRaw(m) && isId(m.id) && isBool(m.ready) && isBool(m.away) ? { id: m.id, name: cleanName(m.name), ready: m.ready, away: m.away } : null));
  const rules = readRules(s.rules);
  const grid = ids(s.grid);
  const { seed, finish, rev, locked, secret, racing, host, term, next } = s;
  if (!isId(host) || !members?.some((m) => m.id === host) || !int(term, 0, 1e6) || !isId(next)) return null;
  if (!rules || !grid || !isSeed(seed) || !(finish === null || num(finish, RACE.start, 60000))) return null;
  if (!int(rev, 0, 1e9) || !isBool(locked) || !isBool(secret) || !isBool(racing)) return null;
  return { host, term, next, members, rules, seed, finish, grid, rev, locked, secret, racing };
}

function readRow(r: unknown): Row | null {
  if (!isRaw(r) || !isId(r.car) || !(r.time === null || num(r.time, 1, 36000)) || !num(r.gap, 0, 1e5)) return null;
  if (r.out !== null && r.out !== 'gaveup' && r.out !== 'left') return null;
  return { car: r.car, time: r.time, gap: r.gap, out: r.out };
}

export function readParty(text: unknown): PartyMsg | null {
  if (typeof text !== 'string' || text.length > 40000) return null;
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRaw(m)) return null;
  const { t } = m;
  switch (t) {
    case 'ping': return num(m.a, -TIME, TIME) ? { t, a: m.a } : null;
    case 'pong': return num(m.a, -TIME, TIME) && num(m.b, -TIME, TIME) ? { t, a: m.a, b: m.b } : null;
    case 'room': {
      const state = readState(m.state);
      return state && isId(m.you) ? { t, you: m.you, state } : null;
    }
    case 'gone': return isId(m.who) && (m.why === 'left' || m.why === 'lost' || m.why === 'kicked') ? { t, who: m.who, why: m.why } : null;
    case 'ready': return isBool(m.on) && int(m.rev, 0, 1e9) ? { t, on: m.on, rev: m.rev } : null;
    case 'away': return isBool(m.on) ? { t, on: m.on } : null;
    case 'start': {
      const grid = ids(m.grid);
      return grid?.length && num(m.at, -TIME, TIME) && int(m.round, 1, 1e6) ? { t, at: m.at, round: m.round, grid } : null;
    }
    case 'finish': return isId(m.car) && num(m.time, 1, 36000) ? { t, car: m.car, time: m.time } : null;
    case 'late': return num(m.at, 0, 40000) ? { t, at: m.at } : null;
    case 'giveup': case 'slow': case 'bye': case 'close': return { t };
    case 'heir': return typeof m.password === 'string' ? { t, password: cleanPass(m.password) } : null;
    case 'orphan': return isId(m.host) && isId(m.pick) && Array.isArray(m.agree) && m.agree.length <= AI_ID && m.agree.every(isId) ? { t, host: m.host, pick: m.pick, agree: m.agree } : null;
    case 'hi': return typeof m.id === 'string' ? { t, id: m.id.slice(0, 40) } : null;
    case 'signal': return int(m.n, 0, 1e6) && typeof m.data === 'string' ? { t, n: m.n, data: m.data } : null;
    case 'relay': return isId(m.who) && typeof m.body === 'string' ? { t, who: m.who, body: m.body } : null;
    case 'end': {
      const rows = list(m.rows, readRow);
      return rows?.length ? { t, rows } : null;
    }
    case 'hit': {
      const h = readHit(m);
      return h && isId(m.to) && isId(m.from) ? { ...h, to: m.to, from: m.from } : null;
    }
    default: return null;
  }
}

/** 한 번에 보내는 차들의 상태. 사람은 자기 차 하나, 방장은 가끔 AI 들을 같이 보낸다 */
export interface Packet {
  round: number;
  /** 상대가 알린 충돌 가운데 마지막으로 처리한 번호 */
  seen: number;
  time: number;
  cars: PacketCar[];
}
export type PacketCar = Pick<Moment, 'car' | 'keys' | 'jump' | 'ghost' | 'hitAt'> & { id: number };

const VERSION = 101; // Duel 의 것과 헷갈리지 않게 한다
const HEAD = 16;
const SIZE = 8 + CAR_SIZE;

export function packCars({ round, seen, time, cars }: Packet): ArrayBuffer {
  const v = new DataView(new ArrayBuffer(HEAD + SIZE * cars.length));
  v.setUint8(0, VERSION);
  v.setUint8(1, round & 255);
  v.setUint8(2, cars.length);
  v.setUint16(4, seen);
  v.setFloat64(8, time);
  cars.forEach((c, i) => {
    const at = HEAD + SIZE * i;
    v.setUint8(at, c.id);
    v.setUint8(at + 1, flagsOf(c));
    v.setUint8(at + 2, c.jump & 255);
    // 부딪힌 지 얼마나 됐는지 (ms). 오래됐으면 없는 것으로 친다
    v.setFloat32(at + 4, c.hitAt >= 0 && time - c.hitAt < 5000 ? time - c.hitAt : -1);
    putCar(v, at + 8, c.car, c.keys);
  });
  return v.buffer as ArrayBuffer;
}

export function readCars(data: unknown): Packet | null {
  if (!(data instanceof ArrayBuffer) || data.byteLength < HEAD) return null;
  const v = new DataView(data);
  const count = v.getUint8(2);
  const time = v.getFloat64(8);
  if (v.getUint8(0) !== VERSION || count > MAX_CARS || data.byteLength !== HEAD + SIZE * count || !num(time, -TIME, TIME)) return null;
  const cars: PacketCar[] = [];
  for (let i = 0; i < count; i++) {
    const at = HEAD + SIZE * i;
    const body = getCar(v, at + 8, v.getUint8(at + 1));
    const ago = v.getFloat32(at + 4);
    if (!body || !num(ago, -1, 5000)) return null;
    cars.push({ ...body, id: v.getUint8(at), jump: v.getUint8(at + 2), hitAt: ago < 0 ? -1 : time - ago });
  }
  return { round: v.getUint8(1), seen: v.getUint16(4), time, cars };
}

const RELAY = 102;
/** 방장이 대신 전할 상태. who 는 relay 말과 같다 */
export function wrapCars(who: number, body: ArrayBuffer): ArrayBuffer {
  const out = new Uint8Array(2 + body.byteLength);
  out.set([RELAY, who]);
  out.set(new Uint8Array(body), 2);
  return out.buffer;
}
export function unwrapCars(data: unknown): { who: number; body: ArrayBuffer } | null {
  if (!(data instanceof ArrayBuffer) || data.byteLength < 2 + HEAD) return null;
  const [kind, who] = new Uint8Array(data, 0, 2);
  return kind === RELAY ? { who: who!, body: data.slice(2) } : null;
}
