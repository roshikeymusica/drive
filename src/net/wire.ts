import { clamp, wrapAngle } from '../core/math';
import { MAX_SEED } from '../modes/route';
import { createCar, type CarInput, type CarState } from '../vehicle/physics';

/** 친구와 주고받는 말. 받은 것은 모두 여기서 형식과 범위를 확인하고, 이상하면 버린다. 시각은 방장 시계의 ms */
export type Msg =
  | { t: 'hello'; v: string; name: string }
  | { t: 'welcome'; name: string; seed: string }
  | { t: 'old' | 'full' | 'behind' | 'giveup' | 'slow' | 'bye' }
  | { t: 'ping'; a: number }
  | { t: 'pong'; a: number; b: number }
  | { t: 'map' | 'ready'; seed: string }
  | { t: 'start'; at: number; round: number }
  | { t: 'finish'; time: number }
  | { t: 'away'; on: boolean }
  | Hit;
/** 부딪혔다는 알림. dx, dz, yaw 는 받는 쪽 차의 속도와 회전이 바뀌어야 하는 양 */
export interface Hit { t: 'hit'; n: number; at: number; dx: number; dz: number; yaw: number }

export const NAME_MAX = 12;
export const NOBODY = '익명';
/** 이보다 세게는 밀리지 않는다 (m/s) */
export const HIT_MAX = 15;

/** 보이지 않는 글자와 글 방향을 뒤집는 글자를 빼고 길이를 자른다. 남는 것이 없으면 익명 */
export function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return NOBODY;
  const text = raw.slice(0, 200).normalize('NFC').replace(/[\p{C}\p{Zl}\p{Zp}\u115f\u1160\u2800\u3164\uffa0]/gu, '').replace(/\s+/g, ' ').trim();
  return [...text].slice(0, NAME_MAX).join('').trim() || NOBODY;
}

const num = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && v >= lo && v <= hi;
const isSeed = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_SEED;
const TIME = 1e13;

export function readMsg(text: unknown): Msg | null {
  if (typeof text !== 'string' || text.length > 1000) return null;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof m !== 'object' || m === null) return null;
  const { t } = m;
  switch (t) {
    case 'hello': return typeof m.v === 'string' ? { t, v: m.v.slice(0, 64), name: cleanName(m.name) } : null;
    case 'welcome': return isSeed(m.seed) ? { t, name: cleanName(m.name), seed: m.seed } : null;
    case 'old': case 'full': case 'behind': case 'giveup': case 'slow': case 'bye': return { t };
    case 'ping': return num(m.a, -TIME, TIME) ? { t, a: m.a } : null;
    case 'pong': return num(m.a, -TIME, TIME) && num(m.b, -TIME, TIME) ? { t, a: m.a, b: m.b } : null;
    case 'map': case 'ready': return isSeed(m.seed) ? { t, seed: m.seed } : null;
    case 'start': return num(m.at, -TIME, TIME) && num(m.round, 1, 1e6) && Number.isInteger(m.round) ? { t, at: m.at, round: m.round } : null;
    case 'finish': return num(m.time, 1, 36000) ? { t, time: m.time } : null;
    case 'away': return typeof m.on === 'boolean' ? { t, on: m.on } : null;
    case 'hit': {
      if (!num(m.n, 1, 65535) || !Number.isInteger(m.n) || !num(m.at, -TIME, TIME) || !num(m.dx, -200, 200) || !num(m.dz, -200, 200) || !num(m.yaw, -10, 10)) return null;
      const k = Math.min(1, HIT_MAX / (Math.hypot(m.dx, m.dz) || 1));
      return { t, n: m.n, at: m.at, dx: m.dx * k, dz: m.dz * k, yaw: clamp(m.yaw, -0.7, 0.7) };
    }
    default: return null;
  }
}

/** 1초에 60번쯤 보내는 내 차의 상태 */
export interface Snapshot {
  round: number;
  /** 이 상태였던 시각 */
  time: number;
  car: CarState;
  keys: CarInput;
  /** 복귀할 때마다 1씩 는다. 바뀌면 순간 이동한 것이다 */
  jump: number;
  /** 내 쪽에서 잠깐 충돌을 꺼 두었는지 */
  ghost: boolean;
  /** 상대가 알린 충돌 가운데 마지막으로 처리한 번호 */
  seen: number;
  /** 내 차가 마지막으로 부딪힌 시각. 없으면 -1 */
  hitAt: number;
}

const VERSION = 1;
// z 는 가장 먼 결승선(길을 따라 50,000m)과 그 뒤로 달리는 거리까지 들어간다. 이만큼 멀어도 float32 의 오차는 4mm 다
const FLOATS = [
  // [이름, 가장 작은 값, 가장 큰 값]
  ['x', -1e5, 1e5], ['y', -500, 500], ['z', -2000, 60000], ['vx', -130, 130], ['vy', -60, 60], ['vz', -130, 130],
  ['heading', -4, 4], ['yawRate', -12, 12], ['steer', -1, 1], ['driftAmount', 0, 1], ['driftTime', 0, 1e4], ['boost', 0, 4.01],
] as const;
const KEYS = [['throttle', 0, 1], ['brake', 0, 1], ['steer', -1, 1]] as const;
const HEAD = 24;
const SNAPSHOT_SIZE = HEAD + (FLOATS.length + KEYS.length) * 4;

export function packSnapshot(s: Snapshot): ArrayBuffer {
  const v = new DataView(new ArrayBuffer(SNAPSHOT_SIZE));
  v.setUint8(0, VERSION);
  v.setUint8(1, s.round & 255);
  v.setUint8(2, (s.car.drifting ? 1 : 0) | (s.car.grounded ? 2 : 0) | (s.ghost ? 4 : 0) | (s.keys.handbrake ? 8 : 0));
  v.setUint8(3, s.jump & 255);
  v.setUint16(4, s.seen);
  v.setFloat64(8, s.time);
  v.setFloat64(16, s.hitAt);
  let at = HEAD;
  for (const [key] of FLOATS) v.setFloat32((at += 4) - 4, key === 'heading' ? wrapAngle(s.car.heading) : s.car[key]);
  for (const [key] of KEYS) v.setFloat32((at += 4) - 4, s.keys[key]);
  return v.buffer as ArrayBuffer;
}

export function readSnapshot(data: unknown): Snapshot | null {
  if (!(data instanceof ArrayBuffer) || data.byteLength !== SNAPSHOT_SIZE) return null;
  const v = new DataView(data);
  const time = v.getFloat64(8);
  const hitAt = v.getFloat64(16);
  if (v.getUint8(0) !== VERSION || !num(time, -TIME, TIME) || !num(hitAt, -TIME, TIME)) return null;
  const flags = v.getUint8(2);
  const car = createCar();
  const keys: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: (flags & 8) > 0 };
  let at = HEAD;
  for (const [key, lo, hi] of FLOATS) if (!num(car[key] = v.getFloat32((at += 4) - 4), lo, hi)) return null;
  for (const [key, lo, hi] of KEYS) if (!num(keys[key] = v.getFloat32((at += 4) - 4), lo, hi)) return null;
  car.drifting = (flags & 1) > 0;
  car.grounded = (flags & 2) > 0;
  return { round: v.getUint8(1), time, car, keys, jump: v.getUint8(3), ghost: (flags & 4) > 0, seen: v.getUint16(4), hitAt };
}
