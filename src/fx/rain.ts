import * as THREE from 'three';
import { stream } from '../core/random';
import { shared } from '../world/atmosphere';

const MOST = 2600;
const BOX = [34, 18, 34] as const; // 카메라를 둘러싼 비의 크기 (m)

/** 카메라를 따라다니는 빗줄기. 빠르게 달릴수록 앞에서 날아드는 것처럼 눕는다 */
export class Rain {
  readonly lines: THREE.LineSegments<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly uniforms = { uFall: { value: 0 }, uSpeed: { value: new THREE.Vector3() } };

  constructor() {
    const rnd = stream(7, 0, 0);
    const pos = new Float32Array(MOST * 6);
    const end = new Float32Array(MOST * 2);
    for (let i = 0; i < MOST; i++) {
      const p = [rnd(), rnd(), rnd()];
      pos.set([...p, ...p], i * 6);
      end[i * 2 + 1] = 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('end', new THREE.BufferAttribute(end, 1));
    this.lines = new THREE.LineSegments(g, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { ...this.uniforms, uVeil: shared.uVeil, uDim: shared.uDim },
      vertexShader: `attribute float end; uniform float uFall; uniform vec3 uSpeed; varying float vA;
        void main() {
          vec3 box = vec3(${BOX.map((v) => v.toFixed(1)).join(', ')});
          vec3 p = mod(position * box + vec3(uFall * 0.12, -uFall, 0.0) - cameraPosition, box) - box * 0.5;
          float away = length(p);
          p += (vec3(2.0, -17.0, 0.0) - uSpeed) * 0.016 * end;
          vA = smoothstep(0.8, 3.0, away) * (1.0 - smoothstep(10.0, 17.0, away)) * (1.0 - 0.7 * end);
          gl_Position = projectionMatrix * viewMatrix * vec4(p + cameraPosition, 1.0);
        }`,
      fragmentShader: `uniform vec4 uVeil; uniform float uDim; varying float vA;
        void main() { gl_FragColor = vec4(uVeil.rgb * 1.5 + 0.06 * (0.3 + uDim), vA * 0.6); }`,
    }));
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 4;
    this.lines.visible = false;
  }

  setAmount(n: number): void {
    this.lines.geometry.setDrawRange(0, Math.min(n, MOST) * 2);
  }

  /** dark 는 터널 속에 들어간 정도. v 는 화면이 따라가는 차의 속도 */
  update(raining: boolean, dark: number, v: { vx: number; vy: number; vz: number }, dt: number): void {
    this.lines.visible = raining && dark < 0.5;
    this.uniforms.uFall.value = (this.uniforms.uFall.value + dt * 17) % (BOX[1] * 1000);
    this.uniforms.uSpeed.value.set(v.vx, v.vy, v.vz);
  }
}
