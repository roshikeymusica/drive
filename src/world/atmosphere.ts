import * as THREE from 'three';
import { LOOK } from '../config/look';
import { DEG } from '../core/math';
import { createNoiseTexture } from '../render/noiseTexture';
import { LAMP_X, LAMP_Y } from './gen/width';

/**
 * 대기 산란으로 하늘색을 계산해 작은 그림(LUT) 한 장에 담는다.
 * 하늘, 안개, 바다 반사가 모두 이 그림을 읽어서 색이 항상 맞는다.
 */
const R_GROUND = 6360e3;
const R_TOP = 6460e3;
const RAYLEIGH = [5.8e-6, 13.5e-6, 33.1e-6].map((v) => v * LOOK.redness) as [number, number, number];
const MIE = 6e-6 * LOOK.haze;
const OZONE = [0.65e-6, 1.88e-6, 0.085e-6].map((v) => v * LOOK.ozone) as [number, number, number];

export const SUN_DIR = new THREE.Vector3(
  Math.sin(LOOK.sunAzimuth * DEG) * Math.cos(LOOK.sunElevation * DEG),
  Math.sin(LOOK.sunElevation * DEG),
  Math.cos(LOOK.sunAzimuth * DEG) * Math.cos(LOOK.sunElevation * DEG),
);

/** 땅까지 도달한 햇빛 색 */
export const SUN_LIGHT = (() => {
  const sum = [0, 0, 0];
  const mu = SUN_DIR.y;
  const r0 = R_GROUND + 50;
  const length = -r0 * mu + Math.sqrt(r0 * r0 * (mu * mu - 1) + R_TOP * R_TOP);
  const n = 200;
  for (let i = 0; i < n; i++) {
    const t = ((i + 0.5) / n) * length;
    const h = Math.sqrt(r0 * r0 + t * t + 2 * r0 * mu * t) - R_GROUND;
    const ozone = Math.max(0, 1 - Math.abs(h - 25000) / 15000);
    for (let c = 0; c < 3; c++) {
      sum[c]! += (RAYLEIGH[c]! * Math.exp(-h / 8000) + MIE * 1.1 * Math.exp(-h / 1200) + OZONE[c]! * ozone) * (length / n);
    }
  }
  return new THREE.Color(...(sum.map((v) => Math.exp(-v) * LOOK.sunPower) as [number, number, number]));
})();

/** 여러 셰이더가 같이 쓰는 값 */
export const shared = {
  uSkyLut: { value: null as THREE.Texture | null },
  uNoise: { value: createNoiseTexture() },
  uSunDir: { value: SUN_DIR },
  uSunLight: { value: SUN_LIGHT },
  uFog: { value: new THREE.Vector3(LOOK.fogDensity, LOOK.seaFogDensity, LOOK.seaFogHeight) },
  uTime: { value: 0 },
};

/** 하늘색 읽기와 안개. amount: 안개 농도 배율, edge: 1이면 맵 끝을 안개로 완전히 가린다 */
export const ATMOSPHERE_GLSL = /* glsl */ `
  uniform sampler2D uSkyLut; uniform sampler2D uNoise;
  uniform vec3 uSunDir; uniform vec3 uSunLight; uniform vec3 uFog; uniform float uTime;
  vec3 skyColor(vec3 d) {
    float e = asin(clamp(d.y, 0.0, 1.0));
    float a = acos(clamp(dot(normalize(d.xz + 1e-5), normalize(uSunDir.xz)), -1.0, 1.0));
    return texture2D(uSkyLut, vec2(a / 3.14159265, sqrt(e / 1.5707963))).rgb;
  }
  vec3 applyFog(vec3 color, vec3 viewPos, float amount, float edge) {
    vec3 w = (vec4(viewPos, 0.0) * viewMatrix).xyz;
    float dist = length(w);
    vec3 d = w / max(dist, 1e-4);
    float k = clamp(w.y / uFog.z, -4.0, 40.0);
    float layer = abs(k) < 1e-3 ? 1.0 : (1.0 - exp(-k)) / k;
    float depth = dist * amount * (uFog.x + uFog.y * exp(-max(cameraPosition.y, 0.0) / uFog.z) * layer);
    vec3 through = exp(-depth * vec3(0.9, 1.0, 1.15));
    through *= 1.0 - edge * smoothstep(1450.0, 1850.0, length(w.xz));
    return mix(skyColor(normalize(vec3(d.x, max(d.y, 0.012), d.z))), color, through);
  }
`;

// Three.js 기본 재질이 쓰는 안개 코드를 위의 안개로 바꿔 끼운다
THREE.ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\nvarying vec3 vFogView;\n#endif';
THREE.ShaderChunk.fog_vertex = '#ifdef USE_FOG\nvFogView = mvPosition.xyz;\n#endif';
THREE.ShaderChunk.fog_pars_fragment = `#ifdef USE_FOG\nvarying vec3 vFogView;\n#endif\n${ATMOSPHERE_GLSL}`;
THREE.ShaderChunk.fog_fragment = '#ifdef USE_FOG\ngl_FragColor.rgb = applyFog(gl_FragColor.rgb, vFogView, 1.0, 1.0);\n#endif';

/** 기본 재질은 모두 이걸 한 번 거쳐야 새 안개가 제대로 보인다 */
export function inAir<M extends THREE.Material>(mat: M): M {
  if (mat.userData.inAir) return mat;
  mat.userData.inAir = true;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = function (shader, renderer) {
    prev.call(this, shader, renderer);
    Object.assign(shader.uniforms, shared);
  };
  return mat;
}

/**
 * 차가 터널에 들어갔을 때의 빛. (터널 들머리의 x, 길바닥 y, z, 어두운 정도) 는 원점을 뺀 화면 좌표다.
 * 바깥 빛을 줄이고, 천장에 줄지어 선 조명을 더한다.
 */
export const indoor = { uIndoor: { value: new THREE.Vector4() } };
export const TUNNEL_GLSL = /* glsl */ `
  const vec3 LAMP_COLOR = vec3(1.0, 0.70, 0.40);
  /** p: 터널 조각 안의 자리(x 는 가운데에서, y 는 길바닥에서, z 는 8m 마다 조명이 4 에 있다) */
  vec3 tunnelLamps(vec3 p, vec3 n) {
    float z = mod(p.z, 8.0);
    float sum = 0.0;
    for (int i = -1; i <= 1; i++) {
      for (int s = -1; s <= 1; s += 2) {
        vec3 l = vec3(float(s) * ${LAMP_X.toFixed(2)}, ${LAMP_Y.toFixed(2)}, 4.0 + float(i) * 8.0) - vec3(p.x, p.y, z);
        float dd = dot(l, l) + 0.35;
        l *= inversesqrt(dd);
        sum += max(dot(n, l) * 0.9 + 0.1, 0.0) * (0.25 + 0.75 * max(l.y, 0.0)) * 54.0 / dd;
      }
    }
    return LAMP_COLOR * (sum + 0.30);
  }`;

/** 터널 속에서 어두워지고 조명이 비치는 재질(차) */
export function underLamps<M extends THREE.Material>(mat: M): M {
  if (mat.userData.underLamps || !(mat instanceof THREE.MeshStandardMaterial)) return mat;
  mat.userData.underLamps = true;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = function (s, r) {
    prev.call(this, s, r);
    Object.assign(s.uniforms, indoor);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform vec4 uIndoor;\n${TUNNEL_GLSL}`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        if (uIndoor.w > 0.0) {
          float open = 1.0 - uIndoor.w * 0.96;
          reflectedLight.directDiffuse *= open; reflectedLight.directSpecular *= open;
          reflectedLight.indirectDiffuse *= open; reflectedLight.indirectSpecular *= open;
          vec3 at = (vec4(-vViewPosition, 0.0) * viewMatrix).xyz + cameraPosition - uIndoor.xyz;
          vec3 nw = (vec4(normal, 0.0) * viewMatrix).xyz;
          vec3 rw = (vec4(reflect(-normalize(vViewPosition), normal), 0.0) * viewMatrix).xyz;
          reflectedLight.indirectDiffuse += diffuseColor.rgb * tunnelLamps(at, nw) * 0.55 * uIndoor.w;
          // 매끈한 면에는 지나가는 조명이 길게 비친다
          float shine = 1.0 - roughnessFactor;
          #ifdef USE_CLEARCOAT
            shine = max(shine, 0.95);
            clearcoatSpecularDirect *= open; clearcoatSpecularIndirect *= open;
          #endif
          float up = (${LAMP_Y.toFixed(2)} - at.y) / max(rw.y, 0.03);
          vec3 hit = at + rw * up;
          float side = 1.0 - smoothstep(0.1, 0.5, abs(abs(hit.x) - ${LAMP_X.toFixed(2)}));
          float lamp = 1.0 - smoothstep(0.6, 1.3, abs(mod(hit.z, 8.0) - 4.0));
          float edge = 0.04 + 0.5 * pow(1.0 - max(dot(nw, normalize(cameraPosition - at - uIndoor.xyz)), 0.0), 4.0);
          reflectedLight.indirectSpecular += LAMP_COLOR * (side * lamp * 26.0 + 0.35) * edge * shine * step(0.0, rw.y) * uIndoor.w;
        }`);
  };
  const key = mat.customProgramCacheKey;
  mat.customProgramCacheKey = function () { return `${key.call(this)}|lamps`; };
  return mat;
}

export function inAirAll(root: THREE.Object3D): void {
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) for (const m of [o.material].flat()) inAir(m as THREE.Material);
  });
}

const vec3 = (v: readonly number[]) => `vec3(${v.map((n) => n.toExponential(4)).join(', ')})`;

/** 하늘색 그림을 한 번 그린다 */
export function bakeSky(renderer: THREE.WebGLRenderer): void {
  const target = new THREE.WebGLRenderTarget(384, 192, { type: THREE.HalfFloatType, depthBuffer: false });
  const material = new THREE.ShaderMaterial({
    depthTest: false, depthWrite: false,
    uniforms: { uSun: { value: SUN_DIR } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      varying vec2 vUv; uniform vec3 uSun;
      const vec3 BR = ${vec3(RAYLEIGH)}; const vec3 BO = ${vec3(OZONE)}; const float BM = ${MIE.toExponential(4)};
      const float RG = ${R_GROUND.toExponential(6)}; const float RT = ${R_TOP.toExponential(6)};
      vec3 density(float h) { return vec3(exp(-h / 8000.0), exp(-h / 1200.0), max(0.0, 1.0 - abs(h - 25000.0) / 15000.0)); }
      float toTop(vec3 p, vec3 d) { float b = dot(p, d); return -b + sqrt(max(0.0, b * b - dot(p, p) + RT * RT)); }
      vec3 extinction(vec3 od) { return BR * od.x + BM * 1.1 * od.y + BO * od.z; }
      vec3 sunOptical(vec3 p) {
        float L = toTop(p, uSun) / 16.0; vec3 od = vec3(0.0);
        for (int i = 0; i < 16; i++) od += density(max(0.0, length(p + uSun * L * (float(i) + 0.5)) - RG)) * L;
        return od;
      }
      void main() {
        float az = vUv.x * 3.14159265, e = vUv.y * vUv.y * 1.5707963;
        vec2 s = normalize(uSun.xz), side = vec2(-s.y, s.x);
        vec2 h = s * cos(az) + side * sin(az);
        vec3 d = vec3(h.x * cos(e), sin(e), h.y * cos(e));
        vec3 p = vec3(0.0, RG + 60.0, 0.0);
        float end = toTop(p, d), mu = dot(d, uSun), last = 0.0;
        vec3 od = vec3(0.0), ray = vec3(0.0), mie = vec3(0.0), multi = vec3(0.0);
        const int N = 56;
        for (int i = 0; i < N; i++) {
          // 땅 가까운 쪽을 더 촘촘히
          float t = end * pow(float(i + 1) / float(N), 2.0), dt = t - last;
          vec3 q = p + d * (last + dt * 0.5); last = t;
          vec3 rho = density(max(0.0, length(q) - RG)) * dt;
          od += rho;
          vec3 sun = sunOptical(q);
          vec3 T = exp(-extinction(od - rho * 0.5 + sun));
          ray += T * rho.x; mie += T * rho.y;
          // 여러 번 튕긴 빛의 근사: 햇빛이 덜 걸러진 채로 사방에서 온다
          multi += exp(-extinction(od + sun * 0.28)) * (BR * rho.x + BM * rho.y);
        }
        float g = 0.78;
        float pr = 0.0596831 * (1.0 + mu * mu);
        float pm = 0.1193662 * ((1.0 - g * g) * (1.0 + mu * mu)) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
        gl_FragColor = vec4(${LOOK.sunPower.toFixed(2)} * (ray * BR * pr + mie * BM * pm + multi * 0.045), 1.0);
      }`,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  renderer.render(quad, new THREE.Camera());
  renderer.setRenderTarget(before);
  material.dispose();
  quad.geometry.dispose();
  shared.uSkyLut.value = target.texture;
}
