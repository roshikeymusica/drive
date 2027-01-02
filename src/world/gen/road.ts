import { clamp, lerp, smoothstep } from '../../core/math';
import { RACE } from '../../config/race';
import { hash, noise1, stream } from '../../core/random';
import { mapStyle, pickSection, type MapStyle, type SectionKind } from './mapStyle';
import { SEGMENT, borderAt } from './segments';
import { depthIn, junctionAt, junctionNear, smax } from './sites';
import { weatherOf, type Weather } from './weather';

/**
 * 시드로 만드는 해안도로.
 *
 * 길은 큰 방향으로 항상 +Z 로 나아간다. z 를 나눈 구간(segments.ts)마다
 * 시드와 구간 번호만으로 모양을 정하고, 구간이 만나는 곳의 위치, 방향, 굽은 정도를
 * 똑같이 맞춰 이어 붙인다. 그래서
 *  - 어느 구간부터 만들어도 같은 길이 나온다
 *  - z 가 계속 늘어나기만 해서 길이 겹칠 수 없다
 *
 * 좌우 거리 d 는 길 진행 방향의 왼쪽(언덕 쪽)이 +, 오른쪽(바다 쪽)이 -.
 */
const STEP = 4; // 길을 이루는 점 사이 거리
const RAIL_GROUP = 8; // 가드레일은 이만큼씩 묶어서 켜고 끈다
const START_STRAIGHT = 120;

/** 다리 때문에 길을 내려도 바다 위로 이만큼은 남긴다 */
const LOWEST = 7;

const RAD = Math.PI / 180;

/** 이보다 급하게 굽은 곳이 있으면 급커브로 친다 (1/반지름 m) */
export const SHARP = 1 / 260;
/** 급커브의 들머리와 끝으로 치는 곳 */
const EDGE = 1 / 420;
/** 기본 코스가 지나가는 구간들(0부터)의 수. 급커브의 양은 이만큼씩 묶어서 맞춘다 */
const COURSE_SEGMENTS = RACE.finish.gate;
/** 가장 긴 코스와 그 뒤로 더 달리는 거리까지 들어가는 구간의 수. COURSE_SEGMENTS 의 배수 */
const LONGEST_SEGMENTS = COURSE_SEGMENTS * 6;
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

/**
 * 차가 살짝 뜨는 언덕: 높이, 길이, 꼭대기 앞뒤로 곧게 두는 거리.
 * 둘레를 dip 만큼 넓고 얕게 파서, 언덕 너머의 길이 다시 올라가며 내려앉을 곳이 미리 보인다.
 */
const HOP = { height: 1.3, length: 64, before: 190, after: 260, dip: 5, width: 440 } as const;
/** 언덕을 두지 않는 곳: 출발선에서 이만큼 안쪽, 구간의 끝(구조물과 결승선)에서 이만큼 안쪽 */
const HOP_START = 700;
const HOP_END = 560;

/** 서서히 굽었다가 서서히 풀리는 한 번의 커브 (각도가 0이면 직선). into 와 out 은 굽고 풀리는 데 걸리는 거리 */
interface Piece {
  len: number;
  into: number;
  out: number;
  curvature: number;
}

const straight = (len: number): Piece => ({ len, into: 0, out: 0, curvature: 0 });

function turn(angle: number, radius: number): Piece {
  const arc = Math.abs(angle) * radius;
  const ramp = Math.min(clamp(radius * 0.35, 30, 90), arc);
  return { len: arc + ramp, into: ramp, out: ramp, curvature: Math.sign(angle) / radius };
}

/** 들어갈 때는 완만하고 갈수록 조여들다가, 가장 급한 곳을 지나면 금방 풀리는 커브. radius 는 가장 급한 곳 */
function tighten(angle: number, radius: number): Piece {
  const arc = Math.abs(angle) * radius;
  const out = 45;
  const into = Math.min(240, 2 * arc - out - 30);
  return { len: arc + (into + out) / 2, into, out, curvature: Math.sign(angle) / radius };
}

/** 조각 안에서 u 미터 갔을 때까지 꺾인 각도 */
function turned(p: Piece, u: number): number {
  if (p.curvature === 0) return 0;
  const S = (t: number) => t * t * t - (t * t * t * t) / 2;
  const { into, out, len } = p;
  if (u < into) return p.curvature * into * S(u / into);
  if (u <= len - out) return p.curvature * (u - into / 2);
  return p.curvature * (len - into / 2 - out / 2 - out * S((len - u) / out));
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
    case 'tighten': {
      const a = side * range(36, 44) * RAD;
      return [turn(a, range(220, 320)), straight(range(20, 60)), tighten(-2 * a, range(95, 125)), straight(range(20, 50)), turn(a, range(200, 300))];
    }
    case 'sweep': {
      const a = side * range(38, 48) * RAD;
      return [turn(a, range(260, 340)), turn(-2 * a, range(230, 350)), turn(a, range(260, 340))];
    }
    case 'zigzag': {
      const a = side * range(13, 18) * RAD;
      const r = range(95, 120);
      const links = Array.from({ length: 3 + Math.floor(rnd() * 3) }, (_, i) => turn(i % 2 ? 2 * a : -2 * a, r));
      return [turn(a, r), ...links, turn(links.length % 2 ? a : -a, r)];
    }
    case 'hop':
      return [straight(HOP.before + HOP.after)]; // 자리를 찾느라 앞을 더 길게 잡기도 한다 (build)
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
  /** 차가 뜨는 언덕 꼭대기의 z */
  readonly hops: readonly number[];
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

/** 뜨는 언덕과 그 둘레 때문에 길이 높아지거나 낮아진 만큼 */
function hopHeight(hops: readonly number[], z: number): number {
  const bell = (d: number, length: number) => (Math.abs(d) < length / 2 ? 0.5 + 0.5 * Math.cos((d / length) * 2 * Math.PI) : 0);
  let y = 0;
  for (const top of hops) y += HOP.height * bell(z - top, HOP.length) - HOP.dip * bell(z - top, HOP.width);
  return y;
}

/** 이 구간에서 출발선과 결승선 사이에 있는 급커브의 길이. 길을 재는 자리가 조금 달라도 모자라지 않게 깐깐하게 센다 */
function sharpLength(seg: RoadSegment, start: number, finish: number): number {
  let sum = 0;
  for (const { from, to } of sharpCorners(seg.curvature, SHARP * 1.03)) {
    for (let i = from + 1; i < to - 1; i++) if (seg.z[i]! > start && seg.z[i]! < finish) sum += seg.s[i + 1]! - seg.s[i]!;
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
  private readonly borders = new Map<number, number>();

  readonly style: MapStyle;
  readonly weather: Weather;
  /** 길 묶음마다 몇 번째로 뽑은 것을 쓰는지 */
  private readonly takes = new Map<number, number>();

  /** finish 는 결승선의 z. null 이면 기본 자리다 (course.ts 의 finishZ). 길 모양은 바뀌지 않는다 */
  constructor(readonly seed: number, readonly walled = false, readonly finish: number | null = null) {
    this.style = mapStyle(seed);
    this.weather = weatherOf(seed);
  }

  /** 구간 k 가 시작하는 z */
  border(k: number): number {
    let z = this.borders.get(k);
    if (z === undefined) {
      if (this.borders.size > 200) this.borders.clear();
      this.borders.set(k, (z = borderAt(this.seed, k)));
    }
    return z;
  }
  /** z 가 들어 있는 구간 */
  indexAt(z: number): number {
    const k = Math.floor(z / SEGMENT);
    if (z < this.border(k)) return k - 1;
    return z >= this.border(k + 1) ? k + 1 : k;
  }

  /** 길의 높이. z 만으로 정해진다 */
  elevation(z: number): number {
    return this.slope(z) + hopHeight(this.segment(this.indexAt(z)).hops, z);
  }

  /** 뜨는 언덕의 꼭대기 근처에서 길이 아래로 굽은 정도(1/m). 다른 곳은 0 */
  crest(z: number): number {
    for (const top of this.segment(this.indexAt(z)).hops) {
      const u = (z - top) / HOP.length;
      if (Math.abs(u) < 0.25) return HOP.height * 0.5 * ((2 * Math.PI) / HOP.length) ** 2 * Math.cos(u * 2 * Math.PI);
    }
    return 0;
  }

  /** 뜨는 언덕을 뺀 높이 */
  private slope(z: number): number {
    // 다리가 놓일 곳은 아치가 들어갈 높이(25~32m)가 되게 길을 완만하게 올리거나 내린다
    const k = Math.round(z / SEGMENT);
    let y = this.hills(z);
    for (let i = k - 1; i <= k + 1; i++) {
      const lift = this.liftAt(i);
      if (lift) y += lift * (1 - smoothstep(60, 1150, Math.abs(z - this.border(i) - 30)));
    }
    return smax(y, LOWEST, 4);
  }

  private liftAt(k: number): number {
    let lift = this.lifts.get(k);
    if (lift === undefined) {
      const j = junctionAt(this.seed, k);
      lift = j?.kind === 'bridge' ? clamp(this.hills(j.z), 25, 32) - this.hills(j.z) : 0;
      if (this.lifts.size > 200) this.lifts.clear();
      this.lifts.set(k, lift);
    }
    return lift;
  }

  private hills(z: number): number {
    const { base, waves: [big, small] } = this.style;
    return base + big[0] * noise1(this.seed, z / big[1], 11) + small[0] * noise1(this.seed, z / small[1], 12);
  }

  /** 그 z 에서 길 중심의 자리 */
  spot(z: number): { x: number; y: number; z: number; heading: number } {
    const seg = this.segment(this.indexAt(z));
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
      if (this.cache.size > 40) {
        this.cache.clear();
        this.rails.clear();
      }
      seg = this.build(k, this.takeOf(k));
      this.cache.set(k, seg);
    }
    return seg;
  }

  /**
   * 레이스 코스에는 부스트를 두 번쯤 채울 만큼 급커브가 있어야 한다. 모자라면 묶음(기본 코스와 같은 네 구간) 전체를 다시 뽑는다.
   * 시드만으로 정해지므로 어느 구간을 먼저 만들어도 답이 같다. 가장 긴 코스보다 먼 구간은 늘 첫 번째 것을 쓴다.
   */
  private takeOf(k: number): number {
    if (k < 0 || k >= LONGEST_SEGMENTS) return 0;
    const first = k - (k % COURSE_SEGMENTS);
    const known = this.takes.get(first);
    if (known !== undefined) return known;
    const start = first === 0 ? RACE.start : this.border(first);
    const finish = this.border(first + COURSE_SEGMENTS) - (first === 0 ? RACE.finish.from : 0);
    let best = 0;
    let most = -1;
    for (let take = 0; take < TAKES && most < RACE.minSharp; take++) {
      let sum = 0;
      for (let i = first; i < first + COURSE_SEGMENTS; i++) sum += sharpLength(this.build(i, take), start, finish);
      if (sum <= most) continue;
      most = sum;
      best = take;
    }
    this.takes.set(first, best);
    return best;
  }

  private build(k: number, take: number): RoadSegment {
    const rnd = stream(this.seed, k, take === 0 ? 22 : 2200 + take);
    const from = this.anchor(k);
    const shift = this.anchor(k + 1) - from;
    const pieces: Piece[] = [straight(START_STRAIGHT)];
    const kinds: SectionKind[] = [];
    const hops: number[] = [];
    const z0 = this.border(k);
    const long = this.border(k + 1) - z0;
    let usedZ = START_STRAIGHT;
    let usedX = 0;
    for (let tries = 0; tries < 12; tries++) {
      const kind = pickSection(this.style, rnd());
      const need = shift - usedX;
      const coin = rnd() < 0.5 ? -1 : 1;
      let part = section(kind, Math.abs(need) > 70 ? Math.sign(need) : coin, rnd);
      if (kind === 'hop') {
        if (hops.length === 2) continue; // 언덕만 이어지지 않게 한다
        const top = this.hopSpot(z0 + usedZ + HOP.before, k === 0 ? HOP_START : 0, z0 + long - HOP_END);
        if (top === null) continue;
        hops.push(top);
        part = [straight(top - z0 - usedZ + HOP.after)];
      }
      const size = walk(part, Math.ceil(part.reduce((n, p) => n + p.len, 0) / 2));
      if (usedZ + size.z > long - 60) continue; // 안 들어가면 다른 종류를 뽑아 본다
      pieces.push(...part);
      kinds.push(kind);
      usedZ += size.z;
      usedX += size.x;
    }
    pieces.push(straight(long - usedZ));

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
    const fix = shift - end.x;
    for (let i = 0; i < count; i++) {
      const t = clamp((z[i]! / end.z), 0, 1);
      // 남는 좌우 차이는 구간 전체에 걸쳐 아주 완만하게 나눠 메운다
      x[i] = from + x[i]! + fix * t * t * t * (t * (t * 6 - 15) + 10);
      z[i] = z0 + t * long;
    }
    z[steps] = z0 + long;
    x[steps] = this.anchor(k + 1);
    for (let i = 0; i < count; i++) {
      y[i] = this.slope(z[i]!) + hopHeight(hops, z[i]!);
      if (i > 0) s[i] = s[i - 1]! + Math.hypot(x[i]! - x[i - 1]!, z[i]! - z[i - 1]!);
      if (i > 0 && i < steps) heading[i] = Math.atan2(x[i + 1]! - x[i - 1]!, z[i + 1]! - z[i - 1]!);
    }
    for (let i = 1; i < steps; i++) {
      curvature[i] = (heading[i + 1]! - heading[i - 1]!) / (s[i + 1]! - s[i - 1]!);
    }
    const length = s[steps]!;
    const scale = (Math.round(length / 12) * 12) / length;
    for (let i = 0; i < count; i++) s[i]! *= scale;
    return { index: k, count, x, z, y, heading, curvature, s, kinds, hops };
  }

  /** from 부터 200m 안에서 언덕 꼭대기를 둘 수 있는 첫 자리. 없으면 null */
  private hopSpot(from: number, least: number, most: number): number | null {
    for (let top = from; top <= from + 200; top += 25) if (top >= least && top <= most && this.landingSeen(top)) return top;
    return null;
  }

  /** 90m 앞에서 보았을 때, 언덕 꼭대기에 가려지지 않고 내려앉을 곳이 보이는 자리인지 */
  private landingSeen(top: number): boolean {
    if (this.slope(top) < LOWEST + HOP.dip + 2) return false; // 둘레를 파도 바다보다 높아야 한다
    const y = (d: number) => this.slope(top + d) + hopHeight([top], top + d);
    const eye = y(-90) + 1.9;
    const rise = (y(0) - eye) / 90;
    for (let d = 60; d <= 140; d += 20) if (y(0) + rise * d > y(d)) return false;
    return true;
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
    const seg = this.segment(this.indexAt(z));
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
    const k1 = this.indexAt(z + range);
    for (let k = this.indexAt(z - range); k <= k1; k++) {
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
