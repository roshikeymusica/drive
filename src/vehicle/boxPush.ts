/** 건물처럼 네모난 것. rot 은 앞(+Z)이 향하는 쪽 */
export interface Box { rot: number; halfX: number; halfZ: number }

/**
 * 돌아간 네모 둘(차와 건물)이 겹쳤으면 차를 밀어낼 방향과 깊이.
 * 두 네모의 변 방향 넷 가운데 가장 얕게 겹친 쪽으로 민다.
 */
export function boxPush(
  car: { x: number; z: number; heading: number }, length: number, width: number, x: number, z: number, box: Box,
): { nx: number; nz: number; depth: number; twist: number } | null {
  const cf = [Math.sin(car.heading), Math.cos(car.heading)] as const;
  const bf = [Math.sin(box.rot), Math.cos(box.rot)] as const;
  const dx = car.x - x;
  const dz = car.z - z;
  let best: { nx: number; nz: number; depth: number } | null = null;
  for (const [ax, az] of [cf, [cf[1], -cf[0]], bf, [bf[1], -bf[0]]] as const) {
    const onCar = length * Math.abs(ax * cf[0] + az * cf[1]) + width * Math.abs(ax * cf[1] - az * cf[0]);
    const onBox = box.halfZ * Math.abs(ax * bf[0] + az * bf[1]) + box.halfX * Math.abs(ax * bf[1] - az * bf[0]);
    const d = dx * ax + dz * az;
    const depth = onCar + onBox - Math.abs(d);
    if (depth <= 0) return null;
    if (!best || depth < best.depth - 1e-9) {
      const s = d >= 0 ? 1 : -1;
      best = { nx: ax * s, nz: az * s, depth };
    }
  }
  // 차의 어느 모서리가 먼저 닿았는지에 따라 머리가 돌아간다
  const { nx, nz } = best!;
  const na = nx * cf[0] + nz * cf[1];
  const nb = nx * cf[1] - nz * cf[0];
  const soft = (v: number) => Math.max(-1, Math.min(1, v * 6));
  const pa = -soft(na) * length;
  const pb = -soft(nb) * width;
  return { ...best!, twist: na * pb - nb * pa };
}
