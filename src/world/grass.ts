import * as THREE from 'three';
import { inAir } from './atmosphere';
import ChunkWorker from './chunkWorker?worker&inline';
import type { GrassRequest } from './chunkWorker';
import { GRASS_STRIDE, GRASS_TILE, generateGrass, type GrassData } from './gen/grass';
import { translucent } from './materials';
import type { GrassShapes } from './props';
import { WorldGround } from './worldGround';

type Shape = { position: THREE.BufferAttribute; index: THREE.BufferAttribute };
interface Tile { mesh: THREE.Mesh<THREE.InstancedBufferGeometry> | null; level: number; total: number; tx: number; tz: number }

/** 임시 풀 한 포기: 서로 다른 쪽으로 휜 잎 네 장 */
function tuft(): Shape {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let b = 0; b < 4; b++) {
    const a = b * 1.7 + 0.4;
    const ox = Math.cos(a * 2.3) * 0.13;
    const oz = Math.sin(a * 2.3) * 0.13;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const tall = [1, 0.8, 0.92, 0.65][b]!;
    const base = pos.length / 3;
    for (const [w, h, bend] of [[-0.013, 0, 0], [0.013, 0, 0], [-0.01, 0.5, 0.07], [0.01, 0.5, 0.07], [0, 1, 0.3]] as const) {
      pos.push(ox + c * w - s * bend, h * tall, oz + s * w + c * bend);
    }
    idx.push(...[0, 1, 2, 2, 1, 3, 2, 3, 4].map((v) => v + base));
  }
  return { position: new THREE.Float32BufferAttribute(pos, 3), index: new THREE.BufferAttribute(new Uint16Array(idx), 1) };
}

/** 차 주변에만 풀을 심고, 지나가면 걷어 낸다. */
export class GrassField {
  readonly root = new THREE.Group();
  private readonly tiles = new Map<string, Tile>();
  private readonly pending = new Set<string>();
  private readonly ready: GrassData[] = [];
  /** 가까이, 중간, 멀리 쓰는 모양 */
  private shapes: Shape[] = [tuft(), tuft(), tuft()];
  private readonly material = grassMaterial();
  private worker: Worker | null = null;
  private local: WorldGround | null = null;
  private epoch = 0;
  private ox = 0;
  private oz = 0;
  private range = 70;
  private amount = 1;

  constructor(private seed: number) {
    try {
      this.worker = new ChunkWorker();
      this.worker.onmessage = (e: MessageEvent<{ epoch: number; data: GrassData }>) => {
        if (e.data.epoch === this.epoch) this.ready.push(e.data.data);
      };
      this.worker.onerror = () => { this.worker = null; this.pending.clear(); };
    } catch { /* 일꾼이 없으면 프레임마다 한 칸씩 직접 만든다 */ }
  }

  setQuality(range: number, amount: number): void {
    this.range = range;
    this.amount = amount;
    (this.material.userData.uRange as { value: number }).value = range;
  }

  /** 진짜 모형으로 바꾼다. 이미 심은 칸도 다음 프레임에 새 모양이 된다 */
  setShapes(shapes: GrassShapes): void {
    this.shapes = shapes.map((g) => ({ position: g.getAttribute('position') as THREE.BufferAttribute, index: g.index! }));
    for (const t of this.tiles.values()) t.level = -1;
  }

  private wear(t: Tile, level: number): void {
    if (!t.mesh || t.level === level) return;
    t.level = level;
    // 모양을 칸마다 복사해 둔다(아주 작다). 그래야 칸을 지울 때 남의 것을 건드리지 않는다
    const old = t.mesh.geometry;
    const g = new THREE.InstancedBufferGeometry();
    const { position, index } = this.shapes[level]!;
    g.setAttribute('position', position.clone());
    g.setAttribute('normal', position.clone()); // 없으면 Three.js 가 면마다 각진 음영으로 바꿔 버린다. 값은 셰이더가 새로 정한다
    g.setIndex(index.clone());
    for (const key of ['iPlace', 'iLook']) g.setAttribute(key, old.getAttribute(key));
    g.boundingSphere = old.boundingSphere;
    t.mesh.geometry = g;
    for (const key of ['iPlace', 'iLook']) old.deleteAttribute(key); // 자리 목록은 새 모양이 이어서 쓴다
    old.dispose();
  }

  setSeed(seed: number): void {
    this.seed = seed;
    this.epoch++;
    this.local = null;
    this.pending.clear();
    this.ready.length = 0;
    for (const key of [...this.tiles.keys()]) this.remove(key);
  }

  setOrigin(x: number, z: number): void {
    this.ox = x;
    this.oz = z;
    for (const t of this.tiles.values()) this.place(t);
  }

  private place(t: Tile): void {
    t.mesh?.position.set(t.tx * GRASS_TILE - this.ox, 0, t.tz * GRASS_TILE - this.oz);
  }

  /** ahead 는 곧 화면이 옮겨 갈 곳. 거기에도 미리 심어 둔다 */
  update(x: number, z: number, ahead: { x: number; z: number } | null = null): void {
    const from = (c: { x: number; z: number }, tx: number, tz: number) => Math.hypot((tx + 0.5) * GRASS_TILE - c.x, (tz + 0.5) * GRASS_TILE - c.z);
    const far = (tx: number, tz: number) => Math.min(from({ x, z }, tx, tz), ahead ? from(ahead, tx, tz) : Infinity);
    for (const [key, t] of this.tiles) {
      const d = far(t.tx, t.tz);
      if (d > this.range + GRASS_TILE * 2) this.remove(key);
      // 멀수록 성기게. 대신 잎이 굵어진다(셰이더)
      else if (t.mesh) {
        this.wear(t, d < 18 ? 0 : d < 34 ? 1 : 2);
        t.mesh.geometry.instanceCount = Math.ceil(t.total * this.amount * Math.min(1, Math.max(0.24, 1.2 - d / 60)));
      }
    }
    const data = this.ready.shift();
    if (data) {
      this.pending.delete(`${data.tx},${data.tz}`);
      this.add(data);
    }
    if (this.pending.size >= (this.worker ? 4 : 1)) return;
    const r = Math.ceil(this.range / GRASS_TILE);
    let best: { tx: number; tz: number; d: number } | null = null;
    for (const c of ahead ? [{ x, z }, ahead] : [{ x, z }]) {
      if (best) break; // 지금 보이는 곳이 먼저
      const mx = Math.floor(c.x / GRASS_TILE);
      const mz = Math.floor(c.z / GRASS_TILE);
      for (let tz = mz - r; tz <= mz + r; tz++) {
        for (let tx = mx - r; tx <= mx + r; tx++) {
          const d = from(c, tx, tz);
          const key = `${tx},${tz}`;
          if (d > this.range + GRASS_TILE * 0.7 || this.tiles.has(key) || this.pending.has(key)) continue;
          if (!best || d < best.d) best = { tx, tz, d };
        }
      }
    }
    if (!best) return;
    const { tx, tz } = best;
    this.pending.add(`${tx},${tz}`);
    if (this.worker) this.worker.postMessage({ epoch: this.epoch, seed: this.seed, tx, tz } satisfies GrassRequest);
    else this.ready.push(generateGrass((this.local ??= new WorldGround(this.seed)), tx, tz));
  }

  private add(data: GrassData): void {
    const key = `${data.tx},${data.tz}`;
    this.remove(key);
    const tile: Tile = { mesh: null, level: -1, total: data.blades.length / GRASS_STRIDE, tx: data.tx, tz: data.tz };
    this.tiles.set(key, tile);
    if (!tile.total) return;
    const g = new THREE.InstancedBufferGeometry();
    const buf = new THREE.InstancedInterleavedBuffer(data.blades, GRASS_STRIDE);
    g.setAttribute('iPlace', new THREE.InterleavedBufferAttribute(buf, 4, 0));
    g.setAttribute('iLook', new THREE.InterleavedBufferAttribute(buf, 4, 4));
    const mid = (data.minY + data.maxY) / 2;
    g.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(GRASS_TILE / 2, mid, GRASS_TILE / 2),
      Math.hypot(GRASS_TILE * 0.72, data.maxY - mid + 1),
    );
    g.instanceCount = 0;
    tile.mesh = new THREE.Mesh(g, this.material);
    tile.mesh.receiveShadow = true;
    this.wear(tile, 2); // 모양이 빈 채로 한 번이라도 그려지면 셰이더가 깨진다
    this.place(tile);
    this.root.add(tile.mesh);
  }

  private remove(key: string): void {
    const t = this.tiles.get(key);
    this.tiles.delete(key);
    if (!t?.mesh) return;
    this.root.remove(t.mesh);
    t.mesh.geometry.dispose();
  }

  get count(): number {
    return this.tiles.size;
  }
}

function grassMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.85, side: THREE.DoubleSide, envMapIntensity: 0.9 });
  const uRange = { value: 70 };
  mat.userData.uRange = uRange;
  mat.onBeforeCompile = (s) => {
    s.uniforms.uRange = uRange;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 iPlace; attribute vec4 iLook; varying vec3 vTint; varying float vTip;
        uniform float uRange; uniform float uTime; uniform sampler2D uNoise;`)
      // 잎마다 법선을 따로 쓰면 지저분해 보인다. 땅처럼 위를 보게 해서 밭 전체가 고르게 빛나게 한다
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = normalize(vec3(sin(iPlace.w) * 0.35, 1.0, cos(iPlace.w) * 0.35));')
      .replace('#include <begin_vertex>', `
        vec3 root = (modelMatrix * vec4(iPlace.xyz, 1.0)).xyz;
        float away = length(root.xz - cameraPosition.xz);
        float grow = 1.0 - smoothstep(uRange * 0.7, uRange, away);
        float c = cos(iPlace.w), sn = sin(iPlace.w), tip = position.y;
        vec3 p = vec3(position.x * c - position.z * sn, position.y, position.x * sn + position.z * c);
        p.xz *= 1.0 + away * 0.03;
        p *= vec3(1.0, iLook.x * grow, 1.0);
        // 바람: 넓게 지나가는 돌풍과 잎의 잔떨림 (타일이 1000m 의 약수라 원점이 바뀌어도 이어진다)
        float gust = texture2D(uNoise, root.xz * 0.012 + uTime * vec2(0.05, 0.028)).b;
        vec2 push = vec2(0.85, 0.5) * (gust * 1.5 - 0.35) + 0.12 * vec2(sin(uTime * 5.0 + iPlace.w * 9.0), cos(uTime * 4.3 + iPlace.w * 7.0));
        p.xz += push * tip * tip * iLook.x * 0.75;
        p.y -= dot(push, push) * tip * tip * iLook.x * 0.16;
        vec3 transformed = iPlace.xyz + p;
        vTint = iLook.yzw; vTip = tip;`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTint; varying float vTip;')
      .replace('#include <color_fragment>', 'diffuseColor.rgb = vTint * mix(0.4, 1.4, vTip);')
      // 양면 재질이 뒷면 법선을 뒤집지 않게 한다
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;')
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${translucent('vTint * vec3(1.15, 1.1, 0.5)', '0.6 * vTip')}`);
  };
  return inAir(mat);
}
