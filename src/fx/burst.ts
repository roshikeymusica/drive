import * as THREE from 'three';
import { hash } from '../core/random';
import { shared } from '../world/atmosphere';

const COUNT = 900;

interface Style {
  color: [number, number, number];
  size: number;
  life: number;
  gravity: number;
  drag: number;
  round: boolean;
}

/** 튀는 조각의 종류. 밝기는 장면의 햇빛 단위에 맞춘 값 */
const STYLES = {
  leaf: { color: [0.16, 0.17, 0.05], size: 0.16, life: 1.8, gravity: 2.5, drag: 1.8, round: false },
  wood: { color: [0.55, 0.3, 0.14], size: 0.11, life: 1.3, gravity: 11, drag: 0.3, round: false },
  water: { color: [0.75, 0.68, 0.72], size: 0.13, life: 1.3, gravity: 9, drag: 0.5, round: true },
  spark: { color: [26, 11, 3], size: 0.045, life: 0.4, gravity: 9, drag: 0.5, round: true },
  dust: { color: [0.5, 0.36, 0.27], size: 0.5, life: 0.9, gravity: -0.4, drag: 2.5, round: true },
} satisfies Record<string, Style>;

/** 잎, 나뭇조각, 물보라, 불꽃. 자리를 돌려 써서 메모리가 늘지 않는다. */
export class Burst {
  readonly points: THREE.Points;
  private readonly pos = new Float32Array(COUNT * 3);
  private readonly vel = new Float32Array(COUNT * 3);
  private readonly color = new Float32Array(COUNT * 3);
  private readonly shape = new Float32Array(COUNT * 3); // 크기, 남은 수명 0..1, 둥근지
  private readonly styles: Style[] = [];
  private readonly uniforms = { uScale: { value: 500 } };
  private next = 0;
  private alive = 0; // 남은 시간. 0이면 계산을 건너뛴다

  constructor() {
    const g = new THREE.BufferGeometry();
    for (const [name, arr] of [['position', this.pos], ['color', this.color], ['shape', this.shape]] as const) {
      g.setAttribute(name, new THREE.BufferAttribute(arr, 3).setUsage(THREE.DynamicDrawUsage));
    }
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: { ...this.uniforms, uDim: shared.uDim },
      vertexShader: `attribute vec3 color; attribute vec3 shape; uniform float uScale; varying vec3 vColor; varying vec2 vShape;
        void main() {
          vColor = color; vShape = shape.yz;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = shape.y > 0.0 ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
          gl_PointSize = max(1.5, uScale * shape.x / max(-mv.z, 0.4));
        }`,
      fragmentShader: `varying vec3 vColor; varying vec2 vShape; uniform float uDim;
        void main() {
          vec2 p = gl_PointCoord - 0.5;
          float round_ = smoothstep(0.5, 0.15, length(p)) * 0.7;
          float flake = step(abs(p.x + p.y * 0.6), 0.2) * step(abs(p.y), 0.42);
          float a = mix(flake, round_, vShape.y) * smoothstep(0.0, 0.35, vShape.x);
          if (a < 0.02) discard;
          gl_FragColor = vec4(vColor * (vColor.r > 2.0 ? 1.0 : max(uDim, 0.12)), a); // 불꽃은 스스로 빛난다
        }`,
    }));
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
    for (let i = 0; i < COUNT; i++) this.styles.push(STYLES.dust);
  }

  setViewport(heightPx: number, fovDeg: number): void {
    this.uniforms.uScale.value = heightPx / (2 * Math.tan((fovDeg * Math.PI) / 360));
  }

  /** (x,y,z) 둘레 spread 미터 안에서 v 방향으로, scatter 만큼 흩어지며 튄다 */
  emit(kind: keyof typeof STYLES, n: number, at: [number, number, number], spread: [number, number], v: [number, number, number], scatter: number): void {
    const s = STYLES[kind];
    for (let k = 0; k < n; k++) {
      const i = this.next++ % COUNT;
      const r = (salt: number) => hash(13, this.next, salt) - 0.5;
      this.pos.set([at[0] + r(1) * 2 * spread[0], at[1] + r(2) * 2 * spread[1], at[2] + r(3) * 2 * spread[0]], i * 3);
      const force = 0.5 + hash(13, this.next, 9);
      this.vel.set([v[0] * force + r(4) * 2 * scatter, v[1] * force + r(5) * scatter, v[2] * force + r(6) * 2 * scatter], i * 3);
      const shade = 0.7 + hash(13, this.next, 7) * 0.6;
      this.color.set([s.color[0] * shade, s.color[1] * shade, s.color[2] * shade], i * 3);
      this.shape.set([s.size * (0.6 + hash(13, this.next, 8) * 0.8), 1, s.round ? 1 : 0], i * 3);
      this.styles[i] = s;
    }
    this.alive = Math.max(this.alive, s.life + 0.1);
    for (const name of ['color', 'shape']) this.points.geometry.getAttribute(name).needsUpdate = true;
  }

  shift(dx: number, dz: number): void {
    for (let i = 0; i < COUNT; i++) {
      this.pos[i * 3]! -= dx;
      this.pos[i * 3 + 2]! -= dz;
    }
  }

  update(dt: number): void {
    this.points.visible = this.alive > 0;
    if (this.alive <= 0) return;
    this.alive -= dt;
    for (let i = 0; i < COUNT; i++) {
      if (this.shape[i * 3 + 1]! <= 0) continue;
      const s = this.styles[i]!;
      this.shape[i * 3 + 1]! -= dt / s.life;
      const keep = Math.exp(-s.drag * dt);
      this.vel[i * 3 + 1]! -= s.gravity * dt;
      for (let a = 0; a < 3; a++) {
        this.vel[i * 3 + a]! *= keep;
        this.pos[i * 3 + a]! += this.vel[i * 3 + a]! * dt;
      }
    }
    this.points.geometry.getAttribute('position').needsUpdate = true;
    this.points.geometry.getAttribute('shape').needsUpdate = true;
  }
}
