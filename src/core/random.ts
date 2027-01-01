/**
 * 시드 기반 난수. 이 프로젝트에서는 Math.random() 을 쓰지 않는다.
 * 같은 입력이면 항상 같은 값(0 이상 1 미만)이 나온다.
 */
export function hash(seed: number, x: number, z: number, salt = 0): number {
  let h = (seed ^ Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(z | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
