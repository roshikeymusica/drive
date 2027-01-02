import { clamp, lerp, smoothstep } from '../../core/math';
import { RACE } from '../../config/race';
import { hash, noise1, stream } from '../../core/random';
import { mapStyle, pickSection, type MapStyle, type SectionKind } from './mapStyle';
import { depthIn, junctionNear, smax } from './sites';

/**
 * 시드로 만드는 해안도로.
 *
 * 길은 큰 방향으로 항상 +Z 로 나아간다. z 를 SEGMENT 길이로 나눈 구간마다
 * 시드와 구간 번호만으로 모양을 정하고, 구간이 만나는 곳의 위치, 방향, 굽은 정도를
 * 똑같이 맞춰 이어 붙인다. 그래서
 *  - 어느 구간부터 만들어도 같은 길이 나온다
 *  - z 가 계속 늘어나기만 해서 길이 겹칠 수 없다
 *
 * 좌우 거리 d 는 길 진행 방향의 왼쪽(언덕 쪽)이 +, 오른쪽(바다 쪽)이 -.
 */
export const SEGMENT = 2400;
const STEP = 4; // 길을 이루는 점 사이 거리
const RAIL_GROUP = 8; // 가드레일은 이만큼씩 묶어서 켜고 끈다
const START_STRAIGHT = 120;

/** 다리 때문에 길을 내려도 바다 위로 이만큼은 남긴다 */
const LOWEST = 7;

const RAD = Math.PI / 180;

/** 이보다 급하게 굽은 곳이 있으면 급커브로 친다 (1/반지름 m) */
const SHARP = 1 / 260;
/** 급커브의 들머리와 끝으로 치는 곳 */
const EDGE = 1 / 420;
/** 레이스 코스가 지나가는 구간들(0부터) */
const COURSE_SEGMENTS = Math.ceil(RACE.finish[1] / SEGMENT);
/** 급커브가 모자란 코스를 다시 뽑아 보는 횟수 */
const TAKES = 60;

/** 곡률을 늘어놓은 것에서 한쪽으로 굽은 급커브를 찾는다. from 부터 to 앞까지의 번호 */
export function sharpCorners(bend: ArrayLike<number>, sharp = SHARP): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (let i = 0; i < bend.length; i++) {
    const side = Math.sign(bend[i]!);
    if (Math.abs(bend[i]!) < EDGE) continue;
    const from = i;
    let most = 0;
    while (i < bend.length && bend[i]! * side >= EDGE) most = Math.max(most, Math.abs(bend[i++]!));
    if (most >= sharp) out.push({ from, to: i });
    i--;
  }
  return out;
}

/** 서서히 굽었다가 서서히 풀리는 한 번의 커브 (각도가 0이면 직선) */
interface Piece {
  len: number;
  ramp: number;
  curvature: number;
}

const straight = (len: number): Piece => ({ len, ramp: 0, curvature: 0 });

function turn(angle: number, radius: number): Piece {
  const arc = Math.abs(angle) * radius;
  const ramp = Math.min(clamp(radius * 0.35, 30, 90), arc);
  return { len: arc + ramp, ramp, curvature: Math.sign(angle) / radius };
}

/** 조각 안에서 u 미터 갔을 때까지 꺾인 각도 */
function turned(p: Piece, u: number): number {
  if (p.curvature === 0) return 0;
  const S = (t: number) => t * t * t - (t * t * t * t) / 2;
  const { ramp: r, len } = p;
  if (u < r) return p.curvature * r * S(u / r);
  if (u <= len - r) return p.curvature * (r / 2 + u - r);
  return p.curvature * (len - r - r * S((len - u) / r));
}

/** 구간 종류별 모양. 좌우로 꺾은 각도의 합은 항상 0이라 끝나면 다시 큰 방향을 본다. */
function section(kind: SectionKind, side: number, rnd: () => number): Piece[] {
  const range = (a: number, b: number) => lerp(a, b, rnd());
  switch (kind) {
    case 'straight':
      return [straight(range(250, 550))];
    case 'gentle': {
      const a = side * range(13, 21) * RAD;
      const r = range(450, 800);
      return [turn(a, r), turn(-2 * a, r), turn(a, r)];
    }
    case 'medium': {
      const a = side * range(26, 42) * RAD;
      return [turn(a, range(170, 340)), straight(range(30, 130)), turn(-a, range(170, 340))];
    }
    case 's': {
      const a = side * range(24, 34) * RAD;
      const r = range(125, 220);
      return [turn(a, r), turn(-2 * a, r), turn(2 * a, r), turn(-2 * a, r), turn(a, r)];
    }
    case 'drift': {
      const a = side * range(36, 47) * RAD;
      const link = range(20, 70);
      return [turn(a, range(140, 190)), straight(link), turn(-2 * a, range(88, 118)), straight(link), turn(a, range(140, 190))];
    }
  }
}

/** 조각들을 따라 걸으며 지나간 거리를 잰다. emit 은 점마다 불린다. */
function walk(pieces: Piece[], steps: number, emit?: (i: number, x: number, z: number) => void): { x: number; z: number } {
  const total = pieces.reduce((n, p) => n + p.len, 0);
  const ds = total / steps;
  let x = 0;
  let z = 0;
  let k = 0;
  let begin = 0;
  let base = 0;
  const headingAt = (s: number) => {
    while (k < pieces.length - 1 && s > begin + pieces[k]!.len) {
      base += turned(pieces[k]!, pieces[k]!.len);
      begin += pieces[k++]!.len;
    }
    return base + turned(pieces[k]!, Math.min(s - begin, pieces[k]!.len));
  };
  emit?.(0, 0, 0);
  for (let i = 0; i < steps; i++) {
    const h = headingAt((i + 0.5) * ds);
    x += Math.sin(h) * ds;
    z += Math.cos(h) * ds;
    emit?.(i + 1, x, z);
  }
  return { x, z };
}

export interface RoadSegment {
  readonly index: number;
  readonly count: number; // 점 개수
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly y: Float64Array;
  readonly heading: Float64Array;
  readonly curvature: Float64Array;
  /** 차선 무늬용 거리. 구간 끝이 점선 간격(12m)의 배수라 이음새가 안 보인다 */
  readonly s: Float64Array;
  readonly kinds: readonly SectionKind[];
}

export interface RoadHit {
  segment: RoadSegment;
  piece: number;
  /** 길 중심에서의 거리. 왼쪽 + */
  d: number;
  x: number;
  z: number;
  y: number;
  heading: number;
  curvature: number;
}

/** 이 구간에서 출발선과 결승선 사이에 있는 급커브의 길이. 길을 재는 자리가 조금 달라도 모자라지 않게 깐깐하게 센다 */
function sharpLength(seg: RoadSegment): number {
  let sum = 0;
  for (const { from, to } of sharpCorners(seg.curvature, SHARP * 1.03)) {
    for (let i = from + 1; i < to - 1; i++) if (seg.z[i]! > RACE.start && seg.z[i]! < RACE.finish[0]) sum += seg.s[i + 1]! - seg.s[i]!;
  }
  return sum;
}

/** 커브에서 안쪽으로 기우는 정도(1m 옆으로 갈 때 높이 변화) */
export const bankOf = (curvature: number) => clamp(curvature * 6, -0.07, 0.07);

export class Road {
  private readonly cache = new Map<number, RoadSegment>();
  /** 가드레일이 필요한지 판단할 때 쓴다. 지형이 연결해 준다 */
  railNeeded: (x: number, z: number, heading: number, y: number) => boolean = () => false;
  private readonly rails = new Map<number, Uint8Array>();
  private readonly lifts = new Map<number, number>();

  readonly style: MapStyle;
  /** 레이스 코스를 몇 번째로 뽑은 것을 쓰는지 */
  private take: number | null = null;

  constructor(readonly seed: number, readonly walled = false) {
    this.style = mapStyle(seed);
  }

  /** 길의 높이. z 만으로 정해진다 */
  elevation(z: number): number {
    const y = this.hills(z);
    // 다리가 놓일 곳은 아치가 들어갈 높이(25~32m)가 되게 길을 완만하게 올리거나 내린다
    const k = Math.round(z / SEGMENT);
    let lift = this.lifts.get(k);
    if (lift === undefined) {
      const j = junctionNear(this.seed, k * SEGMENT + 30);
      lift = j?.kind === 'bridge' ? clamp(this.hills(j.z), 25, 32) - this.hills(j.z) : 0;
      if (this.lifts.size > 200) this.lifts.clear();
      this.lifts.set(k, lift);
    }
    return smax(lift ? y + lift * (1 - smoothstep(60, 1150, Math.abs(z - k * SEGMENT - 30))) : y, LOWEST, 4);
  }

  private hills(z: number): number {
    const { base, waves: [big, small] } = this.style;
    return base + big[0] * noise1(this.seed, z / big[1], 11) + small[0] * noise1(this.seed, z / small[1], 12);
  }

  /** 그 z 에서 길 중심의 자리 */
  spot(z: number): { x: number; y: number; z: number; heading: number } {
    const seg = this.segment(Math.floor(z / SEGMENT));
    const i = this.find(seg, z);
    const t = clamp((z - seg.z[i]!) / (seg.z[i + 1]! - seg.z[i]!), 0, 1);
    return { x: lerp(seg.x[i]!, seg.x[i + 1]!, t), y: lerp(seg.y[i]!, seg.y[i + 1]!, t), z, heading: lerp(seg.heading[i]!, seg.heading[i + 1]!, t) };
  }

  private anchor(k: number): number {
    return (hash(this.seed, k, 0, 21) - 0.5) * 200;
  }

  segment(k: number): RoadSegment {
    let seg = this.cache.get(k);
    if (!seg) {
      if (this.cache.size > 24) {
        this.cache.clear();
        this.rails.clear();
      }
      seg = this.build(k, this.takeOf(k));
      this.cache.set(k, seg);
    }
    return seg;
  }

  /**
   * 레이스 코스에는 부스트를 두 번쯤 채울 만큼 급커브가 있어야 한다. 모자라면 코스 전체를 다시 뽑는다.
   * 시드만으로 정해지므로 어느 구간을 먼저 만들어도 답이 같다. 코스 밖의 구간은 늘 첫 번째 것을 쓴다.
   */
  private takeOf(k: number): number {
    if (k < 0 || k >= COURSE_SEGMENTS) return 0;
    if (this.take !== null) return this.take;
    let best = 0;
    let most = -1;
    for (let take = 0; take < TAKES && most < RACE.minSharp; take++) {
      let sum = 0;
      for (let i = 0; i < COURSE_SEGMENTS; i++) sum += sharpLength(this.build(i, take));
      if (sum <= most) continue;
      most = sum;
      best = take;
    }
    return (this.take = best);
  }

  private build(k: number, take: number): RoadSegment {
    const rnd = stream(this.seed, k, take === 0 ? 22 : 2200 + take);
    const from = this.anchor(k);
    const shift = this.anchor(k + 1) - from;
    const pieces: Piece[] = [straight(START_STRAIGHT)];
    const kinds: SectionKind[] = [];
    let usedZ = START_STRAIGHT;
    let usedX = 0;
    for (let tries = 0; tries < 8; tries++) {
      const kind = pickSection(this.style, rnd());
      const need = shift - usedX;
      const coin = rnd() < 0.5 ? -1 : 1;
      const part = section(kind, Math.abs(need) > 70 ? Math.sign(need) : coin, rnd);
      const size = walk(part, Math.ceil(part.reduce((n, p) => n + p.len, 0) / 2));
      if (usedZ + size.z > SEGMENT - 60) continue; // 안 들어가면 다른 종류를 뽑아 본다
      pieces.push(...part);
      kinds.push(kind);
      usedZ += size.z;
      usedX += size.x;
    }
    pieces.push(straight(SEGMENT - usedZ));

    const total = pieces.reduce((n, p) => n + p.len, 0);
    const steps = Math.round(total / STEP);
    const count = steps + 1;
    const x = new Float64Array(count);
    const z = new Float64Array(count);
    const end = walk(pieces, steps, (i, px, pz) => { x[i] = px; z[i] = pz; });
    const y = new Float64Array(count);
    const s = new Float64Array(count);
    const heading = new Float64Array(count);
    const curvature = new Float64Array(count);
    const z0 = k * SEGMENT;
    const fix = shift - end.x;
    for (let i = 0; i < count; i++) {
      const t = clamp((z[i]! / end.z), 0, 1);
      // 남는 좌우 차이는 구간 전체에 걸쳐 아주 완만하게 나눠 메운다
      x[i] = from + x[i]! + fix * t * t * t * (t * (t * 6 - 15) + 10);
      z[i] = z0 + t * SEGMENT;
    }
    z[steps] = (k + 1) * SEGMENT;
    x[steps] = this.anchor(k + 1);
    for (let i = 0; i < count; i++) {
      y[i] = this.elevation(z[i]!);
      if (i > 0) s[i] = s[i - 1]! + Math.hypot(x[i]! - x[i - 1]!, z[i]! - z[i - 1]!);
      if (i > 0 && i < steps) heading[i] = Math.atan2(x[i + 1]! - x[i - 1]!, z[i + 1]! - z[i - 1]!);
    }
    for (let i = 1; i < steps; i++) {
      curvature[i] = (heading[i + 1]! - heading[i - 1]!) / (s[i + 1]! - s[i - 1]!);
    }
    const length = s[steps]!;
    const scale = (Math.round(length / 12) * 12) / length;
    for (let i = 0; i < count; i++) s[i]! *= scale;
    return { index: k, count, x, z, y, heading, curvature, s, kinds };
  }

  /** z 이하인 마지막 점의 번호 */
  private find(seg: RoadSegment, z: number): number {
    let lo = 0;
    let hi = seg.count - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (seg.z[mid]! <= z) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** 그 z 에서 길 중심의 x */
  xAt(z: number): number {
    const seg = this.segment(Math.floor(z / SEGMENT));
    const i = this.find(seg, z);
    const t = clamp((z - seg.z[i]!) / (seg.z[i + 1]! - seg.z[i]!), 0, 1);
    return lerp(seg.x[i]!, seg.x[i + 1]!, t);
  }

  /** range 미터 안에서 가장 가까운 길 위의 점. 없으면 null */
  nearest(x: number, z: number, range: number): RoadHit | null {
    // 길이 비스듬해도(최대 약 57도) 이보다 멀면 range 안에 들어올 수 없다
    if (Math.abs(x - this.xAt(z)) > range * 1.9) return null;
    let best = range * range;
    let hit: { seg: RoadSegment; i: number; t: number } | null = null;
    const k1 = Math.floor((z + range) / SEGMENT);
    for (let k = Math.floor((z - range) / SEGMENT); k <= k1; k++) {
      const seg = this.segment(k);
      for (let i = this.find(seg, z - range); i < seg.count - 1 && seg.z[i]! <= z + range; i++) {
        const ax = seg.x[i]!;
        const az = seg.z[i]!;
        const bx = seg.x[i + 1]! - ax;
        const bz = seg.z[i + 1]! - az;
        const t = clamp(((x - ax) * bx + (z - az) * bz) / (bx * bx + bz * bz), 0, 1);
        const dx = x - ax - bx * t;
        const dz = z - az - bz * t;
        const dd = dx * dx + dz * dz;
        if (dd < best) {
          best = dd;
          hit = { seg, i, t };
        }
      }
    }
    if (!hit) return null;
    const { seg, i, t } = hit;
    const mix = (a: Float64Array) => lerp(a[i]!, a[i + 1]!, t);
    const hx = mix(seg.x);
    const hz = mix(seg.z);
    const heading = mix(seg.heading);
    const side = (x - hx) * Math.cos(heading) - (z - hz) * Math.sin(heading);
    return {
      segment: seg, piece: i, d: Math.sign(side) * Math.sqrt(best),
      x: hx, z: hz, y: mix(seg.y), heading, curvature: mix(seg.curvature),
    };
  }

  /** 이 조각의 바다 쪽(side -1)이나 언덕 쪽(1)에 가드레일이 있는지 */
  hasRail(seg: RoadSegment, piece: number, side: 1 | -1 = -1): boolean {
    if (this.walled) {
      // 벽과 난간이 시작되는 곳까지 겹쳐 세워 틈을 남기지 않는다
      const inside = (z: number) => {
        const j = junctionNear(this.seed, z);
        return j !== null && j.kind !== 'rest' && depthIn(j, z) > 0;
      };
      return !(inside(seg.z[piece]!) && inside(seg.z[piece + 1]!));
    }
    if (side > 0) return false;
    if (piece < 0) return this.hasRail(this.segment(seg.index - 1), this.segment(seg.index - 1).count - 2);
    if (piece > seg.count - 2) return this.hasRail(this.segment(seg.index + 1), 0);
    // 터널과 다리에는 벽과 난간이 있고, 휴게소는 드나들 수 있게 비운다
    const j = junctionNear(this.seed, seg.z[piece]!);
    if (j && depthIn(j, seg.z[piece]!) > (j.kind === 'rest' ? -16 : -3)) return false;
    let flags = this.rails.get(seg.index);
    if (!flags) {
      flags = new Uint8Array(Math.ceil(seg.count / RAIL_GROUP));
      for (let g = 0; g < flags.length; g++) {
        const i = Math.min(g * RAIL_GROUP + RAIL_GROUP / 2, seg.count - 1);
        flags[g] = this.railNeeded(seg.x[i]!, seg.z[i]!, seg.heading[i]!, seg.y[i]!) ? 1 : 0;
      }
      this.rails.set(seg.index, flags);
    }
    return flags[Math.floor(piece / RAIL_GROUP)] === 1;
  }
}
