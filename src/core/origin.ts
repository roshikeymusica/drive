/**
 * 원점 재조정(floating origin).
 * 게임 좌표는 정밀한 숫자로 계산하고, 그릴 때만 차 근처의 원점을 뺀 작은 숫자를 쓴다.
 * 원점은 SNAP 의 배수로만 옮겨서, 바닥 무늬처럼 반복되는 것들이 어긋나지 않는다.
 */
const SNAP = 1000;

export class RenderOrigin {
  x = 0;
  z = 0;

  /** 차가 멀어졌으면 원점을 옮기고, 옮긴 양을 onShift 로 알려준다. */
  update(x: number, z: number, onShift: (dx: number, dz: number) => void): void {
    if (Math.abs(x - this.x) < SNAP && Math.abs(z - this.z) < SNAP) return;
    const nx = Math.round(x / SNAP) * SNAP;
    const nz = Math.round(z / SNAP) * SNAP;
    const dx = nx - this.x;
    const dz = nz - this.z;
    this.x = nx;
    this.z = nz;
    onShift(dx, dz);
  }
}
