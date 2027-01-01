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

/** 글자로 된 시드를 숫자로 바꾼다. */
export function seedFromText(text: string): number {
  let h = 0x811c9dc5;
  for (const ch of text.trim().normalize('NFC')) h = Math.imul(h ^ ch.codePointAt(0)!, 0x01000193);
  return h | 0;
}

/** 부르는 순서대로 값이 나오는 난수. 구간이나 청크 하나 안에서만 쓴다. */
export function stream(seed: number, a: number, salt: number): () => number {
  let n = 0;
  return () => hash(seed, a, n++, salt);
}

const ease = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

/** 부드럽게 이어지는 1차원 잡음 0..1 */
export function noise1(seed: number, x: number, salt: number): number {
  const i = Math.floor(x);
  const a = hash(seed, i, 0, salt);
  return a + (hash(seed, i + 1, 0, salt) - a) * ease(x - i);
}

/** 부드럽게 이어지는 2차원 잡음 0..1 */
export function noise2(seed: number, x: number, z: number, salt: number): number {
  const i = Math.floor(x);
  const j = Math.floor(z);
  const u = ease(x - i);
  const a = hash(seed, i, j, salt);
  const b = hash(seed, i + 1, j, salt);
  const c = hash(seed, i, j + 1, salt);
  const d = hash(seed, i + 1, j + 1, salt);
  const top = a + (b - a) * u;
  return top + (c + (d - c) * u - top) * ease(z - j);
}

/** 크고 작은 잡음을 겹친 것 0..1 */
export function fbm(seed: number, x: number, z: number, salt: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    sum += noise2(seed, x, z, salt + o) * amp;
    total += amp;
    amp *= 0.5;
    x *= 2.03;
    z *= 2.03;
  }
  return sum / total;
}
