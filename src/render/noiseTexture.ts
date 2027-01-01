import * as THREE from 'three';
import { hash } from '../core/random';

/**
 * 사방으로 이어지는 잡음 그림 한 장. 물결, 구름, 바람, 아스팔트 결에 두루 쓴다.
 * r,g: 기울기(-1..1 을 0..1 로), b: 높이, a: 더 거친 높이
 */
const SIZE = 256;

function tiled(x: number, y: number, period: number, salt: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const s = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const m = (v: number) => ((v % period) + period) % period;
  const h = (a: number, b: number) => hash(99, m(a), m(b), salt);
  const u = s(x - i);
  const a = h(i, j) + (h(i + 1, j) - h(i, j)) * u;
  const b = h(i, j + 1) + (h(i + 1, j + 1) - h(i, j + 1)) * u;
  return a + (b - a) * s(y - j);
}

export function createNoiseTexture(): THREE.DataTexture {
  const layer = (first: number, octaves: number, fall: number, salt: number) => {
    const out = new Float32Array(SIZE * SIZE);
    let lo = Infinity;
    let hi = -Infinity;
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        let v = 0;
        let amp = 1;
        for (let o = 0, p = first; o < octaves; o++, p *= 2, amp *= fall) v += tiled((x / SIZE) * p, (y / SIZE) * p, p, salt + o) * amp;
        out[y * SIZE + x] = v;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
    }
    return out.map((v) => (v - lo) / (hi - lo));
  };
  const soft = layer(6, 4, 0.5, 1);
  const rough = layer(16, 4, 0.75, 11);
  const data = new Uint8Array(SIZE * SIZE * 4);
  const at = (x: number, y: number) => soft[((y + SIZE) % SIZE) * SIZE + ((x + SIZE) % SIZE)]!;
  const pack = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = (y * SIZE + x) * 4;
      data[i] = pack(0.5 + (at(x + 1, y) - at(x - 1, y)) * 5);
      data[i + 1] = pack(0.5 + (at(x, y + 1) - at(x, y - 1)) * 5);
      data[i + 2] = pack(at(x, y));
      data[i + 3] = pack(rough[y * SIZE + x]!);
    }
  }
  const tex = new THREE.DataTexture(data, SIZE, SIZE);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}
