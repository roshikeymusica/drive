import * as THREE from 'three';
import { shared } from '../world/atmosphere';
import { clamp } from '../core/math';
import { hash } from '../core/random';
import type { CarState } from '../vehicle/physics';

const SEGMENTS = 1400;
const PUFFS = 260;
const REAR = -1.3;
const TRACK = 0.82;
const HALF_WIDTH = 0.12;

/** 드리프트할 때 남는 타이어 자국과 연기. 자리를 돌려 쓰므로 메모리가 늘지 않는다. */
export class TireFx {
  readonly group = new THREE.Group();
  private readonly skid: THREE.Mesh;
  private readonly skidPos = new Float32Array(SEGMENTS * 12);
  private readonly skidAlpha = new Float32Array(SEGMENTS * 4);
  private nextSegment = 0;
  /** 바퀴별 직전 자국의 끝 두 점 [x1,z1,x2,z2,높이]. 끊겼으면 null */
  private readonly last: (number[] | null)[] = [null, null];

  private readonly smoke: THREE.Points;
  private readonly puffPos = new Float32Array(PUFFS * 3);
  private readonly puffLife = new Float32Array(PUFFS); // 1 → 0
  private readonly puffVel = new Float32Array(PUFFS * 3);
  private nextPuff = 0;
  private puffTimer = 0;
  private readonly smokeUniforms = { uScale: { value: 500 } };

  constructor() {
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(this.skidPos, 3).setUsage(THREE.DynamicDrawUsage));
    sg.setAttribute('alpha', new THREE.BufferAttribute(this.skidAlpha, 1).setUsage(THREE.DynamicDrawUsage));
    const index = new Uint16Array(SEGMENTS * 6);
    for (let i = 0; i < SEGMENTS; i++) index.set([0, 1, 2, 2, 1, 3].map((v) => v + i * 4), i * 6);
    sg.setIndex(new THREE.BufferAttribute(index, 1));
    this.skid = new THREE.Mesh(sg, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      vertexShader: `attribute float alpha; varying float a;
        void main() { a = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying float a; void main() { gl_FragColor = vec4(0.012, 0.01, 0.012, a); }`,
    }));

    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(this.puffPos, 3).setUsage(THREE.DynamicDrawUsage));
    pg.setAttribute('life', new THREE.BufferAttribute(this.puffLife, 1).setUsage(THREE.DynamicDrawUsage));
    this.smoke = new THREE.Points(pg, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: { ...this.smokeUniforms, uDim: shared.uDim },
      vertexShader: `attribute float life; uniform float uScale; varying float vLife;
        void main() {
          vLife = life;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = life > 0.0 ? projectionMatrix * mv : vec4(2.0, 2.0, 2.0, 1.0);
          gl_PointSize = uScale * mix(3.4, 0.5, life) / max(-mv.z, 0.5);
        }`,
      fragmentShader: `varying float vLife; uniform float uDim;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.0, d); a *= a * vLife * smoothstep(1.0, 0.85, vLife) * 0.34;
          gl_FragColor = vec4(max(uDim, 0.12) * mix(vec3(0.30, 0.24, 0.28), vec3(1.05, 0.66, 0.42), 1.0 - gl_PointCoord.y), a);
        }`,
    }));
    this.skid.frustumCulled = this.smoke.frustumCulled = false;
    this.smoke.renderOrder = 2;
    this.group.add(this.skid, this.smoke);
  }

  setViewport(heightPx: number, fovDeg: number): void {
    this.smokeUniforms.uScale.value = heightPx / (2 * Math.tan((fovDeg * Math.PI) / 360));
  }

  /** 순간이동했을 때 자국이 길게 이어지지 않도록 */
  breakTrail(): void {
    this.last[0] = this.last[1] = null;
  }

  shift(dx: number, dz: number): void {
    for (const arr of [this.skidPos, this.puffPos]) {
      for (let i = 0; i < arr.length; i += 3) {
        arr[i]! -= dx;
        arr[i + 2]! -= dz;
      }
    }
    for (const l of this.last) if (l) { l[0]! -= dx; l[1]! -= dz; l[2]! -= dx; l[3]! -= dz; }
    this.skid.geometry.getAttribute('position').needsUpdate = true;
  }

  update(c: CarState, px: number, pz: number, handbrake: boolean, dt: number, floor: (x: number, z: number) => number): void {
    const speed = Math.hypot(c.vx, c.vz);
    const slide = clamp((Math.abs(c.slip) - 0.1) / 0.45, 0, 1) * (c.grounded ? clamp((speed - 3) / 6, 0, 1) : 0);
    const strength = Math.max(slide, handbrake && c.grounded && speed > 4 ? 0.5 : 0);
    const fx = Math.sin(c.heading);
    const fz = Math.cos(c.heading);
    for (let w = 0; w < 2; w++) {
      const side = w === 0 ? TRACK : -TRACK;
      const x = px + fx * REAR + fz * side;
      const z = pz + fz * REAR - fx * side;
      this.mark(w, x, z, c.vx, c.vz, speed, strength, floor);
    }
    this.puffTimer += dt * slide * 75;
    while (this.puffTimer > 1) {
      this.puffTimer -= 1;
      const i = this.nextPuff++ % PUFFS;
      const r = (salt: number) => hash(7, this.nextPuff, salt) - 0.5;
      const side = this.nextPuff % 2 ? TRACK : -TRACK;
      this.puffPos.set([px + fx * REAR + fz * side + r(1) * 0.4, c.y + 0.2, pz + fz * REAR - fx * side + r(2) * 0.4], i * 3);
      this.puffVel.set([c.vx * 0.22 + r(3) * 2, 0.7 + r(4) * 0.6, c.vz * 0.22 + r(5) * 2], i * 3);
      this.puffLife[i] = 0.75 + slide * 0.25;
    }
    for (let i = 0; i < PUFFS; i++) {
      if (this.puffLife[i]! <= 0) continue;
      this.puffLife[i]! -= dt / 1.5;
      const slow = Math.exp(-1.5 * dt);
      for (let k = 0; k < 3; k++) {
        this.puffPos[i * 3 + k]! += this.puffVel[i * 3 + k]! * dt;
        if (k !== 1) this.puffVel[i * 3 + k]! *= slow;
      }
    }
    this.smoke.geometry.getAttribute('position').needsUpdate = true;
    this.smoke.geometry.getAttribute('life').needsUpdate = true;
  }

  private mark(w: number, x: number, z: number, vx: number, vz: number, speed: number, strength: number, floor: (x: number, z: number) => number): void {
    if (strength < 0.05) {
      this.last[w] = null;
      return;
    }
    const nx = (vz / speed) * HALF_WIDTH;
    const nz = (-vx / speed) * HALF_WIDTH;
    const end = [x + nx, z + nz, x - nx, z - nz, floor(x, z) + 0.025];
    const from = this.last[w];
    if (!from) {
      this.last[w] = end;
      return;
    }
    if (Math.hypot(end[0]! - from[0]!, end[1]! - from[1]!) < 0.3) return;
    const i = this.nextSegment++ % SEGMENTS;
    const y0 = from[4]!;
    const y1 = end[4]!;
    this.skidPos.set([from[0]!, y0, from[1]!, from[2]!, y0, from[3]!, end[0]!, y1, end[1]!, end[2]!, y1, end[3]!], i * 12);
    this.skidAlpha.fill(strength * 0.6, i * 4, i * 4 + 4);
    this.last[w] = end;
    this.skid.geometry.getAttribute('position').needsUpdate = true;
    this.skid.geometry.getAttribute('alpha').needsUpdate = true;
  }
}
