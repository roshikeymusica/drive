import * as THREE from 'three';

/**
 * 원점이 옮겨져도 무늬가 튀지 않게, 무늬 계산에는 원점 위치를 다시 더한다.
 * 숫자가 커지지 않도록 20km 로 접는다(무늬도 20km 마다 정확히 반복된다).
 */
export const originUniform = { value: new THREE.Vector2() };
export function setOrigin(x: number, z: number): void {
  const fold = (v: number) => ((v % 20000) + 20000) % 20000;
  originUniform.value.set(fold(x), fold(z));
}

const NOISE = /* glsl */ `
  uniform vec2 uOrigin; varying vec3 vPos;
  float h21(vec2 p) { p = fract(p * vec2(0.1031, 0.1137)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
  float wnoise(vec2 g, float f) {
    vec2 p = mod(g * f + mod(uOrigin * f, 1000.0), 1000.0);
    vec2 i = floor(p), k = fract(p), j = mod(i + 1.0, 1000.0);
    k = k * k * (3.0 - 2.0 * k);
    return mix(mix(h21(i), h21(vec2(j.x, i.y)), k.x), mix(h21(vec2(i.x, j.y)), h21(j), k.x), k.y);
  }
  // 멀어서 무늬가 픽셀보다 작아지면 평균값으로 바꿔 자글거림을 막는다
  float detail(vec2 g, float f) { return mix(wnoise(g, f), 0.5, smoothstep(0.3, 1.0, (fwidth(g.x) + fwidth(g.y)) * f)); }
`;

function withWorldPosition(mat: THREE.MeshStandardMaterial, colorCode: string, varying = '', attribute = '', assign = ''): THREE.MeshStandardMaterial {
  mat.onBeforeCompile = (s) => {
    s.uniforms.uOrigin = originUniform;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vPos;\n${attribute}${varying}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvPos = (modelMatrix * vec4(position, 1.0)).xyz;\n${assign}`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\n${NOISE}${varying}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${colorCode}`);
  };
  mat.customProgramCacheKey = () => colorCode;
  return mat;
}

export function groundMaterial(): THREE.Material {
  return withWorldPosition(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }), /* glsl */ `
    float steep = 1.0 - smoothstep(0.6, 0.85, normalize(cross(dFdx(vPos), dFdy(vPos))).y * (gl_FrontFacing ? 1.0 : -1.0));
    float n = detail(vPos.xz, 0.05) * 0.35 + detail(vPos.xz, 0.4) * 0.3 + detail(vPos.xz, 3.0) * 0.35;
    // 바위에는 가로로 쌓인 층 무늬
    float layer = detail(vec2(vPos.y * 1.2 + n * 2.0, (vPos.x + vPos.z) * 0.08), 1.0);
    diffuseColor.rgb *= mix(0.55 + 0.9 * n, 0.5 + 0.55 * layer + 0.45 * n, clamp(steep, 0.0, 1.0));
  `);
}

export function roadMaterial(): THREE.Material {
  return withWorldPosition(new THREE.MeshStandardMaterial({ roughness: 0.82 }), /* glsl */ `
    float grain = detail(vPos.xz, 14.0);
    float worn = detail(vPos.xz, 0.2);
    vec3 road = vec3(0.058, 0.054, 0.058) * (0.7 + 0.6 * grain) * (0.8 + 0.4 * worn);
    // 바퀴가 지나다닌 자리는 살짝 반들거린다
    float track = exp(-pow((abs(abs(vLane.x) - 2.75) - 0.85) * 2.2, 2.0));
    road *= 1.0 - 0.22 * track;
    float aa = fwidth(vLane.x) + 0.002;
    float far = 0.06 / max(0.06, aa * 0.6);
    float dashAa = fwidth(vLane.y) + 0.01;
    float dash = smoothstep(-dashAa, dashAa, abs(mod(vLane.y, 12.0) - 6.0) - 3.5);
    float center = (1.0 - smoothstep(0.07 - aa, 0.07 + aa, abs(vLane.x))) * mix(dash, 0.42, smoothstep(2.0, 6.0, dashAa));
    float edge = 1.0 - smoothstep(0.075 - aa, 0.075 + aa, abs(abs(vLane.x) - 5.2));
    road = mix(road, vec3(0.78, 0.55, 0.16), center * far * (0.6 + 0.4 * grain));
    road = mix(road, vec3(0.72, 0.68, 0.62), edge * far * (0.6 + 0.4 * grain));
    diffuseColor.rgb = road;
  `, 'varying vec2 vLane;', 'attribute vec2 lane;\n', 'vLane = lane;');
}
