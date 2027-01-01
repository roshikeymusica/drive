import type { Tuning } from '../config/tuning';
import { clamp } from '../core/math';
import type { Obstacle } from '../world/obstacles';
import { boxPush } from './boxPush';
import type { CarState } from './physics';

const HALF_WIDTH = 0.95;
const HALF_LENGTH = 2.2;

export interface Hit {
  obstacle: Obstacle;
  kind: 'break' | 'bump';
  /** 부딪힌 빠르기 (m/s) */
  speed: number;
}

/** 차(돌아간 네모)와 나무, 바위, 길가 기둥(동그라미)의 충돌. 부딪힌 것들을 돌려준다. */
export function collide(c: CarState, obstacles: Obstacle[], t: Tuning): Hit[] {
  const hits: Hit[] = [];
  for (const o of obstacles) {
    if (c.y > o.top || c.y < o.item.y - 3) continue;
    const fx = Math.sin(c.heading);
    const fz = Math.cos(c.heading);
    if (o.box) {
      const p = boxPush(c, HALF_LENGTH, HALF_WIDTH, o.item.x, o.item.z, o.box);
      if (p) {
        c.x += p.nx * p.depth;
        c.z += p.nz * p.depth;
        const into = -(c.vx * p.nx + c.vz * p.nz);
        if (into <= 0) continue;
        c.vx += p.nx * into * (1 + t.rockBounce);
        c.vz += p.nz * into * (1 + t.rockBounce);
        c.yawRate += clamp(p.twist * into * -0.03, -1.5, 1.5);
        if (into > 1.5) hits.push({ obstacle: o, kind: 'bump', speed: into });
      }
      continue;
    }
    const dx = o.item.x - c.x;
    const dz = o.item.z - c.z;
    // 차를 기준으로 한 위치: 앞(a), 왼쪽(b)
    const a = dx * fx + dz * fz;
    const b = dx * fz - dz * fx;
    const pa = clamp(a, -HALF_LENGTH, HALF_LENGTH);
    const pb = clamp(b, -HALF_WIDTH, HALF_WIDTH);
    let na = pa - a;
    let nb = pb - b;
    let gap = Math.hypot(na, nb);
    if (gap >= o.radius) continue;
    let depth = o.radius - gap;
    if (gap < 1e-6) {
      // 중심이 차 안까지 들어온 경우: 가장 얕은 면으로 밀어낸다
      const outA = HALF_LENGTH - Math.abs(a);
      const outB = HALF_WIDTH - Math.abs(b);
      na = outA < outB ? -Math.sign(a || 1) : 0;
      nb = outA < outB ? 0 : -Math.sign(b || 1);
      depth = o.radius + Math.min(outA, outB);
      gap = 1;
    }
    na /= gap;
    nb /= gap;
    // 물체에서 차 쪽으로 향하는 방향
    const nx = na * fx + nb * fz;
    const nz = na * fz - nb * fx;
    const into = -(c.vx * nx + c.vz * nz);
    const speed = Math.hypot(c.vx, c.vz);

    if (o.breakable && into > t.treeBreakSpeed * Math.min(1, o.weight * 2)) {
      // 굵은 나무일수록 더 잃지만, 달리던 흐름이 끊길 만큼은 아니다
      const keep = Math.max(0.55, 1 - (t.treeLoss * o.weight) / speed);
      c.vx *= keep;
      c.vz *= keep;
      c.yawRate += clamp(pb / HALF_WIDTH, -1, 1) * 0.35;
      hits.push({ obstacle: o, kind: 'break', speed: into });
      continue;
    }
    c.x += nx * depth;
    c.z += nz * depth;
    if (into <= 0) continue;
    const push = into * (1 + (o.breakable ? 0 : t.rockBounce));
    c.vx += nx * push;
    c.vz += nz * push;
    c.yawRate += clamp((na * pb - nb * pa) * into * -0.03, -1.5, 1.5);
    if (into > 1.5) hits.push({ obstacle: o, kind: 'bump', speed: into });
  }
  return hits;
}
