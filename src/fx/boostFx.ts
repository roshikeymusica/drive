import * as THREE from 'three';
import { clamp, damp } from '../core/math';

/** 차체 기준 배기구 끝의 자리 (assets/blender/car.py) */
const PIPES = [-0.7, -0.6, 0.6, 0.7].map((x) => new THREE.Vector3(x, 0.268, -2.2));
const POINTS = 32; // 선 하나의 마디 수
const LENGTH = 9; // 선의 길이(m)
const GAP = 0.3; // 마디 사이 최소 거리(m)
const WIDTH = 0.035;
const FLAME = 0.6;

const ADD = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide } as const;

/** 부스트를 쓰는 차의 배기구에서 나오는 푸른 불꽃과, 지나온 길을 따라 남는 푸른 빛의 선. 차마다 하나씩 둔다 */
export class BoostFx {
  readonly group = new THREE.Group();
  private readonly uniforms = { uPower: { value: 0 }, uTime: { value: 0 } };
  private readonly pos = new Float32Array(PIPES.length * POINTS * 2 * 3);
  private readonly fade = new Float32Array(PIPES.length * POINTS * 2);
  private readonly lines: THREE.Mesh;
  private readonly flames: THREE.Mesh;
  /** 배기구들이 지나온 자리. 앞이 최근 */
  private trail: THREE.Vector3[][] = [];
  private power = 0;
  private readonly along = new THREE.Vector3();
  private readonly side = new THREE.Vector3();

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('fade', new THREE.BufferAttribute(this.fade, 1).setUsage(THREE.DynamicDrawUsage));
    const idx: number[] = [];
    for (let p = 0; p < PIPES.length; p++) {
      for (let i = 0; i < POINTS - 1; i++) {
        const q = (p * POINTS + i) * 2;
        idx.push(q, q + 1, q + 2, q + 1, q + 3, q + 2);
      }
    }
    g.setIndex(idx);
    this.lines = new THREE.Mesh(g, new THREE.ShaderMaterial({
      ...ADD, uniforms: this.uniforms,
      vertexShader: `attribute float fade; varying float vFade;
        void main() { vFade = fade; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying float vFade; uniform float uPower;
        void main() { gl_FragColor = vec4(vec3(0.04, 0.75, 5.0) * vFade * vFade * uPower, 1.0); }`,
    }));

    // 뒤로 갈수록 가늘어지는 원뿔
    const cone = new THREE.CylinderGeometry(0.004, 0.034, 1, 10, 4, true).translate(0, 0.5, 0).rotateX(-Math.PI / 2);
    const one = cone.toNonIndexed().getAttribute('position');
    const flame = new Float32Array(PIPES.length * one.count * 3);
    PIPES.forEach((p, k) => {
      for (let i = 0; i < one.count; i++) flame.set([one.getX(i) + p.x, one.getY(i) + p.y, one.getZ(i)], (k * one.count + i) * 3);
    });
    cone.dispose();
    const f = new THREE.BufferGeometry();
    f.setAttribute('position', new THREE.BufferAttribute(flame, 3));
    this.flames = new THREE.Mesh(f, new THREE.ShaderMaterial({
      ...ADD, uniforms: this.uniforms,
      vertexShader: `uniform float uPower; uniform float uTime; varying float vT;
        void main() {
          vT = -position.z;
          float flick = 0.8 + 0.2 * sin(uTime * 71.0 + position.x * 40.0) * sin(uTime * 43.0);
          vec3 p = vec3(position.xy, ${PIPES[0]!.z.toFixed(3)} + position.z * ${FLAME.toFixed(2)} * uPower * flick);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: `uniform float uPower; varying float vT;
        void main() { gl_FragColor = vec4(mix(vec3(0.8, 2.2, 6.0), vec3(0.04, 0.6, 4.5), smoothstep(0.0, 0.45, vT)) * pow(1.0 - vT, 1.5) * uPower, 1.0); }`,
    }));
    this.flames.matrixAutoUpdate = false;
    for (const m of [this.lines, this.flames]) {
      m.frustumCulled = false;
      m.renderOrder = 4;
      this.group.add(m);
    }
    this.group.visible = false;
  }

  /** 차를 옮겼을 때 옛 자리와 이어지지 않게 */
  breakTrail(): void {
    this.trail.length = 0;
  }

  shift(dx: number, dz: number): void {
    for (const points of this.trail) for (const p of points) { p.x -= dx; p.z -= dz; }
  }

  /** body 는 기울어지는 차체 */
  update(on: boolean, body: THREE.Object3D, camera: THREE.Camera, dt: number): void {
    this.power += ((on ? 1 : 0) - this.power) * damp(on ? 14 : 7, dt);
    this.group.visible = this.power > 0.02;
    if (!this.group.visible) {
      this.breakTrail();
      return;
    }
    this.uniforms.uPower.value = this.power;
    this.uniforms.uTime.value = (this.uniforms.uTime.value + dt) % 100;
    body.updateWorldMatrix(true, false);
    this.flames.matrix.copy(body.matrixWorld);

    const head = PIPES.map((p) => p.clone().applyMatrix4(body.matrixWorld));
    // 맨 앞은 늘 지금 배기구에 붙어 있고, 충분히 움직였을 때만 마디를 하나 남긴다
    if (this.trail.length > 1 && this.trail[1]![0]!.distanceTo(head[0]!) < GAP) this.trail[0] = head;
    else this.trail.unshift(head);
    if (this.trail.length > POINTS) this.trail.length = POINTS;

    const eye = camera.position;
    for (let p = 0; p < PIPES.length; p++) {
      let far = 0;
      for (let i = 0; i < POINTS; i++) {
        const n = Math.min(i, this.trail.length - 1);
        const at = this.trail[n]![p]!;
        const before = this.trail[Math.max(n - 1, 0)]![p]!;
        const after = this.trail[Math.min(n + 1, this.trail.length - 1)]![p]!;
        if (i === n && n > 0) far += at.distanceTo(before);
        // 선이 늘 카메라를 마주 보게 폭을 준다
        this.side.subVectors(eye, at).cross(this.along.subVectors(before, after)).normalize().multiplyScalar(WIDTH / 2);
        const q = (p * POINTS + i) * 2;
        this.pos.set([at.x + this.side.x, at.y + this.side.y, at.z + this.side.z, at.x - this.side.x, at.y - this.side.y, at.z - this.side.z], q * 3);
        this.fade[q] = this.fade[q + 1] = clamp(1 - far / LENGTH, 0, 1);
      }
    }
    for (const name of ['position', 'fade']) this.lines.geometry.getAttribute(name).needsUpdate = true;
  }
}
