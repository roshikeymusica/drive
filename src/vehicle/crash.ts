import { clamp } from '../core/math';
import { boxPush } from './boxPush';
import type { CarState, Ground } from './physics';

export const HALF_WIDTH = 0.95;
export const HALF_LENGTH = 2.2;
const REACH = Math.hypot(HALF_WIDTH, HALF_LENGTH) * 2;
const BOUNCE = 0.15;
const RUB = 0.04; // 비빌 때 나란한 방향의 속도가 서로 닮아 가는 정도

/** 두 차의 충돌. 반씩 밀어내고 속도를 나눈다. 부딪힌 빠르기(m/s)를 돌려주고, 안 닿았으면 null */
export function crash(a: CarState, b: CarState): number | null {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  if (dx * dx + dz * dz > REACH * REACH || Math.abs(a.y - b.y) > 1.3) return null;
  const p = boxPush(a, HALF_LENGTH, HALF_WIDTH, b.x, b.z, { rot: b.heading, halfX: HALF_WIDTH, halfZ: HALF_LENGTH });
  if (!p) return null;
  const { nx, nz } = p;
  // 깊게 겹쳤을 때 한 번에 튕겨 나가지 않게 나눠서 민다
  const move = Math.min(p.depth, 0.12) / 2;
  a.x += nx * move;
  a.z += nz * move;
  b.x -= nx * move;
  b.z -= nz * move;
  const into = -((a.vx - b.vx) * nx + (a.vz - b.vz) * nz);
  if (into <= 0) return 0;
  const push = (into * (1 + BOUNCE)) / 2;
  const along = ((a.vx - b.vx) * nz - (a.vz - b.vz) * nx) * RUB * Math.min(1, into);
  a.vx += nx * push - nz * along;
  a.vz += nz * push + nx * along;
  b.vx -= nx * push - nz * along;
  b.vz -= nz * push + nx * along;
  // 빗맞으면 머리가 돌아간다. 상대 쪽에서 본 모서리도 따로 잰다
  const q = boxPush(b, HALF_LENGTH, HALF_WIDTH, a.x, a.z, { rot: a.heading, halfX: HALF_WIDTH, halfZ: HALF_LENGTH });
  a.yawRate += clamp(p.twist * into * -0.015, -0.7, 0.7);
  if (q) b.yawRate += clamp(q.twist * into * -0.015, -0.7, 0.7);
  return into;
}

/** 다른 차에 밀려 가드레일을 넘지 않게 한다 */
export function keepInside(c: CarState, ground: Ground): void {
  const rail = ground.rail(c.x, c.z, c.y);
  if (!rail) return;
  c.x += rail.nx * rail.depth;
  c.z += rail.nz * rail.depth;
  const into = -(c.vx * rail.nx + c.vz * rail.nz);
  if (into <= 0) return;
  c.vx += rail.nx * into;
  c.vz += rail.nz * into;
}
