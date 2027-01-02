import * as THREE from 'three';
import { indoor, night } from '../world/atmosphere';
import { LOOK } from '../config/look';
import type { Quality } from './quality';

/**
 * 한 프레임을 완성하는 순서
 *   장면(밝기 제한 없이) → 구석 그늘(SSAO) → 빛 번짐(블룸) → 모션 블러, 색 보정, 화면 출력
 */
const VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const MAX_CARS = 5; // 움직임 번짐에서 빼는 차의 수
const BLOOM_LEVELS = 6;

const pass = (uniforms: Record<string, THREE.IUniform>, fragmentShader: string, extra: THREE.ShaderMaterialParameters = {}) =>
  new THREE.ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader: `varying vec2 vUv;\n${fragmentShader}`, depthTest: false, depthWrite: false, ...extra });

const DEPTH_GLSL = /* glsl */ `
  uniform sampler2D tDepth; uniform mat4 uInvProj;
  vec3 viewAt(vec2 uv) { vec4 p = uInvProj * vec4(vec3(uv, texture2D(tDepth, uv).r) * 2.0 - 1.0, 1.0); return p.xyz / p.w; }
`;

export class Pipeline {
  private scene!: THREE.WebGLRenderTarget;
  private ao: THREE.WebGLRenderTarget[] = [];
  private bloom: THREE.WebGLRenderTarget[] = [];
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private readonly flat = new THREE.Camera();
  private readonly white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  private readonly prevViewProj = new THREE.Matrix4();
  private readonly viewProj = new THREE.Matrix4();
  private readonly shiftMatrix = new THREE.Matrix4();
  private hasPrev = false;
  private scale = 1;

  private readonly aoPass = pass({
    tDepth: { value: null }, uInvProj: { value: new THREE.Matrix4() }, uProj: { value: new THREE.Matrix4() }, uSize: { value: new THREE.Vector2() },
  }, /* glsl */ `
    ${DEPTH_GLSL} uniform mat4 uProj; uniform vec2 uSize;
    void main() {
      vec3 p = viewAt(vUv);
      float fade = 1.0 - smoothstep(45.0, 90.0, -p.z);
      if (fade <= 0.0) { gl_FragColor = vec4(1.0); return; }
      // 깊이 차이가 작은 쪽 이웃으로 면의 방향을 구해야 물체 가장자리에 띠가 안 생긴다
      vec2 px = 1.0 / uSize;
      vec3 r = viewAt(vUv + vec2(px.x, 0.0)) - p, l = p - viewAt(vUv - vec2(px.x, 0.0));
      vec3 u = viewAt(vUv + vec2(0.0, px.y)) - p, d = p - viewAt(vUv - vec2(0.0, px.y));
      vec3 n = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(u.z) < abs(d.z) ? u : d));
      float turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
      float radius = 0.9, sum = 0.0;
      vec2 reach = radius * vec2(uProj[0][0], uProj[1][1]) * 0.5 / max(-p.z, 0.5);
      reach = min(reach, vec2(0.12));
      const int N = 12;
      for (int i = 0; i < N; i++) {
        float t = (float(i) + 0.5) / float(N), a = turn + float(i) * 2.3999632;
        vec3 v = viewAt(vUv + vec2(cos(a), sin(a)) * sqrt(t) * reach) - p;
        float vv = dot(v, v);
        sum += max(dot(v, n) - 0.02 - 0.0015 * -p.z, 0.0) / (sqrt(vv) + 0.05) * (1.0 - smoothstep(radius * 0.6, radius * 1.6, sqrt(vv)));
      }
      float ao = clamp(1.0 - sum / float(N) * 2.1, 0.0, 1.0);
      gl_FragColor = vec4(mix(1.0, ao, fade));
    }`);

  private readonly aoBlur = pass({
    tAo: { value: null }, tDepth: { value: null }, uInvProj: { value: new THREE.Matrix4() }, uSize: { value: new THREE.Vector2() },
  }, /* glsl */ `
    ${DEPTH_GLSL} uniform sampler2D tAo; uniform vec2 uSize;
    void main() {
      float z = viewAt(vUv).z, sum = 0.0, w = 0.0;
      for (int i = -2; i <= 2; i++) for (int j = -2; j <= 2; j++) {
        vec2 uv = vUv + vec2(float(i), float(j)) / uSize;
        float k = exp(-abs(viewAt(uv).z - z) * 3.0 / (1.0 - z * 0.03));
        sum += texture2D(tAo, uv).r * k; w += k;
      }
      gl_FragColor = vec4(sum / w);
    }`);

  private readonly down = pass({ tMap: { value: null }, uPx: { value: new THREE.Vector2() }, uFirst: { value: 0 } }, /* glsl */ `
    uniform sampler2D tMap; uniform vec2 uPx; uniform float uFirst;
    vec4 tap(float x, float y) {
      vec3 c = min(texture2D(tMap, vUv + vec2(x, y) * uPx).rgb, 80.0);
      // 아주 밝은 점 하나가 화면을 번쩍이게 하지 않도록 누른다
      float w = uFirst > 0.5 ? 1.0 / (1.0 + max(c.r, max(c.g, c.b)) * 0.25) : 1.0;
      return vec4(c * w, w);
    }
    void main() {
      vec4 s = tap(0.0, 0.0) * 4.0 + (tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0)) * 4.0
        + (tap(-2.0, 0.0) + tap(2.0, 0.0) + tap(0.0, -2.0) + tap(0.0, 2.0)) * 2.0 + tap(-2.0, -2.0) + tap(2.0, -2.0) + tap(-2.0, 2.0) + tap(2.0, 2.0);
      gl_FragColor = vec4(s.rgb / s.w, 1.0);
    }`);

  private readonly up = pass({ tMap: { value: null }, uPx: { value: new THREE.Vector2() } }, /* glsl */ `
    uniform sampler2D tMap; uniform vec2 uPx;
    vec3 t(float x, float y) { return texture2D(tMap, vUv + vec2(x, y) * uPx).rgb; }
    void main() {
      gl_FragColor = vec4((t(0.0, 0.0) * 4.0 + (t(-1.0, 0.0) + t(1.0, 0.0) + t(0.0, -1.0) + t(0.0, 1.0)) * 2.0
        + t(-1.0, -1.0) + t(1.0, -1.0) + t(-1.0, 1.0) + t(1.0, 1.0)) / 16.0, 1.0);
    }`, { blending: THREE.AdditiveBlending, transparent: true });

  private readonly final = pass({
    tScene: { value: null }, tDepth: { value: null }, tBloom: { value: null }, tAo: { value: null },
    uInvProj: { value: new THREE.Matrix4() }, uInvView: { value: new THREE.Matrix4() }, uPrev: { value: new THREE.Matrix4() },
    uCars: { value: Array.from({ length: MAX_CARS }, () => new THREE.Matrix4()) }, uCount: { value: 1 }, uBlur: { value: 0 }, uFrame: { value: 0 },
    uSharp: { value: new THREE.Vector3() }, uNight: night.uNight, uIndoor: indoor.uIndoor,
  }, /* glsl */ `
    ${DEPTH_GLSL}
    uniform sampler2D tScene; uniform sampler2D tBloom; uniform sampler2D tAo;
    uniform mat4 uInvView; uniform mat4 uPrev; uniform mat4 uCars[${MAX_CARS}]; uniform int uCount; uniform float uBlur; uniform float uFrame; uniform vec3 uSharp; uniform float uNight; uniform vec4 uIndoor;
    vec3 worldAt(vec2 uv) { return (uInvView * vec4(viewAt(uv), 1.0)).xyz; }
    // 같이 달리는 차는 카메라와 같이 움직이니 번지면 안 된다
    bool onCar(vec3 w) {
      for (int i = 0; i < uCount; i++) {
        vec3 p = abs((uCars[i] * vec4(w, 1.0)).xyz - vec3(0.0, 0.72, 0.0));
        if (p.x < 1.25 && p.y < 0.72 && p.z < 2.5) return true;
      }
      return false;
    }
    float noise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
    vec3 lit(vec2 uv) { return min(texture2D(tScene, uv).rgb, 80.0) * texture2D(tAo, uv).r; }
    vec3 tone(vec3 c) { // ACES 근사(Hill)
      c = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * c;
      c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081);
      return clamp(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * c, 0.0, 1.0);
    }
    void main() {
      vec3 c = lit(vUv);
      if (uSharp.z > 0.0) { // 해상도를 낮췄을 때 흐릿함을 덜어 준다
        vec3 around = lit(vUv + vec2(uSharp.x, 0.0)) + lit(vUv - vec2(uSharp.x, 0.0)) + lit(vUv + vec2(0.0, uSharp.y)) + lit(vUv - vec2(0.0, uSharp.y));
        vec3 k = c / (1.0 + c), a = around * 0.25; a = a / (1.0 + a);
        k = clamp(k + (k - a) * uSharp.z, 0.0, 0.98); c = k / (1.0 - k);
      }
      if (uBlur > 0.0) {
        vec3 w = worldAt(vUv);
        if (!onCar(w)) {
          vec4 q = uPrev * vec4(w, 1.0);
          vec2 v = (vUv - (q.xy / q.w * 0.5 + 0.5)) * uBlur;
          float len = length(v);
          v *= min(1.0, 0.045 / max(len, 1e-5));
          if (q.w > 0.0 && len > 0.0006) {
            float jitter = noise(gl_FragCoord.xy + uFrame * 5.588) - 0.5, total = 1.0;
            const int N = 10;
            for (int i = 0; i < N; i++) {
              vec2 uv = clamp(vUv + v * ((float(i) + 0.5 + jitter) / float(N) - 0.5), 0.001, 0.999);
              if (onCar(worldAt(uv))) continue;
              c += lit(uv); total += 1.0;
            }
            c /= total;
          }
        }
      }
      c = mix(c, texture2D(tBloom, vUv).rgb / ${BLOOM_LEVELS.toFixed(1)}, ${LOOK.bloom.toFixed(3)} * 2.0);
      c *= ${LOOK.exposure.toFixed(3)} * 1.7;
      vec2 e = vUv - 0.5;
      c *= 1.0 - ${LOOK.vignette.toFixed(3)} * smoothstep(0.1, 0.75, dot(e, e) * 1.6);
      c = tone(c);
      // 색 보정: 어두운 곳은 보랏빛, 밝은 곳은 금빛
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, ${LOOK.saturation.toFixed(3)});
      float lift = mix(1.0, ${LOOK.lift.toFixed(3)}, max(uNight, uIndoor.w));
      c += vec3(0.010, 0.002, 0.020) * lift * (1.0 - smoothstep(0.0, 0.35, l));
      c *= mix(vec3(0.98, 0.97, 1.06), vec3(1.03, 1.0, 0.95), smoothstep(0.1, 0.7, l));
      c = clamp(c, 0.0, 1.0);
      c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
      gl_FragColor = vec4(c + (noise(gl_FragCoord.xy + uFrame * 3.17) - 0.5) / 200.0, 1.0); // 하늘에 띠가 생기지 않게
    }`);

  constructor(private readonly renderer: THREE.WebGLRenderer, private quality: Quality) {
    this.quad.frustumCulled = false;
    this.white.needsUpdate = true;
    this.resize(quality, 1);
  }

  /** 화면 크기, 옵션, 해상도 배율이 바뀌었을 때 */
  resize(quality: Quality, scale: number): void {
    this.quality = quality;
    this.scale = scale;
    for (const t of [this.scene, ...this.ao, ...this.bloom]) {
      t?.depthTexture?.dispose();
      t?.dispose();
    }
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const w = Math.max(2, Math.round(size.x * scale));
    const h = Math.max(2, Math.round(size.y * scale));
    this.scene = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: quality.msaa, depthTexture: new THREE.DepthTexture(w, h, THREE.UnsignedIntType) });
    const half = () => new THREE.WebGLRenderTarget(w >> 1, h >> 1, { depthBuffer: false, format: THREE.RedFormat });
    this.ao = quality.ssao ? [half(), half()] : [];
    this.bloom = [];
    for (let i = 0, bw = w, bh = h; i < BLOOM_LEVELS; i++) {
      bw = Math.max(2, bw >> 1);
      bh = Math.max(2, bh >> 1);
      this.bloom.push(new THREE.WebGLRenderTarget(bw, bh, { type: THREE.HalfFloatType, depthBuffer: false }));
    }
    this.hasPrev = false;
  }

  /** 카메라가 순간이동하면 그 프레임은 번지지 않게 */
  cut(): void {
    this.hasPrev = false;
  }

  /** 원점이 옮겨지면 직전 카메라 위치도 같이 옮겨야 한 프레임 번쩍이지 않는다 */
  shift(dx: number, dz: number): void {
    this.prevViewProj.multiply(this.shiftMatrix.makeTranslation(dx, 0, dz));
  }

  private draw(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quad, this.flat);
  }

  /** cars 는 번지면 안 되는 차들의 자리. 내 차가 먼저, 그다음 가까운 차부터 */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, cars: readonly THREE.Matrix4[], dt: number, blur: number): void {
    const r = this.renderer;
    const auto = r.autoClear;
    r.setRenderTarget(this.scene);
    r.autoClear = true;
    r.render(scene, camera);
    r.autoClear = false;
    const depth = this.scene.depthTexture;

    if (this.ao.length) {
      const [a, b] = this.ao as [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
      for (const m of [this.aoPass, this.aoBlur]) {
        m.uniforms.tDepth!.value = depth;
        m.uniforms.uInvProj!.value.copy(camera.projectionMatrixInverse);
        m.uniforms.uSize!.value.set(a.width, a.height);
      }
      this.aoPass.uniforms.uProj!.value.copy(camera.projectionMatrix);
      this.draw(this.aoPass, a);
      this.aoBlur.uniforms.tAo!.value = a.texture;
      this.draw(this.aoBlur, b);
    }

    let src: THREE.WebGLRenderTarget = this.scene;
    this.bloom.forEach((target, i) => {
      this.down.uniforms.tMap!.value = src.texture;
      this.down.uniforms.uPx!.value.set(1 / src.width, 1 / src.height);
      this.down.uniforms.uFirst!.value = i === 0 ? 1 : 0;
      this.draw(this.down, target);
      src = target;
    });
    for (let i = BLOOM_LEVELS - 1; i > 0; i--) {
      const from = this.bloom[i]!;
      this.up.uniforms.tMap!.value = from.texture;
      this.up.uniforms.uPx!.value.set(1 / from.width, 1 / from.height);
      this.draw(this.up, this.bloom[i - 1]!);
    }

    this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const u = this.final.uniforms;
    u.tScene!.value = this.scene.texture;
    u.tDepth!.value = depth;
    u.tBloom!.value = this.bloom[0]!.texture;
    u.tAo!.value = this.ao[1]?.texture ?? this.white;
    u.uInvProj!.value.copy(camera.projectionMatrixInverse);
    u.uInvView!.value.copy(camera.matrixWorld);
    u.uPrev!.value.copy(this.prevViewProj);
    u.uCount!.value = Math.min(cars.length, MAX_CARS);
    for (let i = 0; i < u.uCount!.value; i++) u.uCars!.value[i].copy(cars[i]).invert();
    // 번지는 길이는 프레임 수와 무관하게 항상 1/60초의 절반쯤
    u.uBlur!.value = this.quality.motionBlur && this.hasPrev && dt > 0 ? Math.min((blur * 0.5) / 60 / dt, 3) : 0;
    u.uFrame!.value = (u.uFrame!.value + 1) % 64;
    u.uSharp!.value.set(1 / this.scene.width, 1 / this.scene.height, this.scale < 0.98 ? 0.35 : 0);
    this.draw(this.final, null);
    r.autoClear = auto;
    this.prevViewProj.copy(this.viewProj);
    this.hasPrev = true;
  }

  get size(): string {
    return `${this.scene.width}×${this.scene.height}`;
  }
}
