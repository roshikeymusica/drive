import * as THREE from 'three';
import { inAir } from './atmosphere';
import { DEEP_WATER } from './sea';

/**
 * 원점이 옮겨져도 무늬가 튀지 않게, 무늬 계산에는 원점 위치를 다시 더한다.
 * 숫자가 커지지 않도록 20km 로 접는다(무늬도 20km 마다 정확히 반복된다).
 */
const originUniform = { value: new THREE.Vector2() };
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

/** 얇은 잎을 뚫고 나오는 햇빛. 해를 마주 볼 때 잎 가장자리가 빛난다. */
export const translucent = (color: string, amount: string) => /* glsl */ `
  {
    vec3 sunView = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
    float through = pow(max(dot(normalize(vViewPosition), -sunView), 0.0), 3.0);
    // directLight.color 에는 그림자가 이미 반영돼 있다
    reflectedLight.directDiffuse += directLight.color * (${color}) * (${amount}) * (0.06 + 0.5 * through);
  }`;

interface Parts { key: string; varying?: string; attribute?: string; assign?: string; color: string; bump: string; rough?: string; finish?: string; fog?: string }

function surface(mat: THREE.MeshStandardMaterial, p: Parts): THREE.MeshStandardMaterial {
  mat.onBeforeCompile = (s) => {
    s.uniforms.uOrigin = originUniform;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vPos;\n${p.attribute ?? ''}${p.varying ?? ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvPos = (modelMatrix * vec4(position, 1.0)).xyz;\n${p.assign ?? ''}`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\n${p.varying ?? ''}`)
      .replace('void main() {', `${NOISE}\nvoid main() {`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${p.color}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${p.rough ?? ''}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${p.bump}`)
      .replace('#include <opaque_fragment>', `${p.finish ?? ''}\n#include <opaque_fragment>`)
      .replace('#include <fog_fragment>', p.fog ?? '#include <fog_fragment>');
  };
  mat.customProgramCacheKey = () => p.key;
  return inAir(mat);
}

export function groundMaterial(): THREE.Material {
  return surface(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }), {
    key: 'ground',
    // 물속 땅은 바다와 같은 농도의 안개를 써야 윤곽이 비쳐 보이지 않는다
    fog: 'float wet = smoothstep(0.0, -1.5, vPos.y); gl_FragColor.rgb = applyFog(gl_FragColor.rgb, vFogView, mix(1.0, 0.45, wet), 1.0 - wet);',
    color: /* glsl */ `
      vec3 up = normalize((vec4(normalize(vNormal), 0.0) * viewMatrix).xyz);
      float steep = 1.0 - smoothstep(0.62, 0.84, up.y);
      float n = detail(vPos.xz, 0.05) * 0.35 + detail(vPos.xz, 0.4) * 0.3 + detail(vPos.xz, 3.0) * 0.35;
      // 바위에는 가로로 쌓인 층 무늬
      float strata = vPos.y * 0.9 + n * 1.6;
      float layer = detail(vec2(strata, (vPos.x + vPos.z) * 0.08), 1.0) * 0.6 + detail(vec2(strata * 3.7, (vPos.x - vPos.z) * 0.2), 1.0) * 0.4;
      diffuseColor.rgb *= mix(0.6 + 0.8 * n, 0.42 + 0.75 * layer + 0.4 * n, steep);`,
    bump: /* glsl */ `
      {
        vec2 b = (texture2D(uNoise, vPos.xz * 0.05).rg - 0.5) * 0.7 + (texture2D(uNoise, vPos.xz * 0.37).rg - 0.5) * 0.6;
        // 절벽은 위에서 내려다본 무늬가 늘어나니 옆에서 본 무늬를 쓴다
        vec2 c = (texture2D(uNoise, vec2(vPos.x + vPos.z, vPos.y * 1.6) * 0.06).rg - 0.5) * 1.9;
        vec3 w = normalize(up + mix(vec3(-b.x, 0.0, -b.y), vec3(-c.x * 0.6, -c.y, -c.x * 0.6), steep));
        normal = normalize((viewMatrix * vec4(w, 0.0)).xyz);
      }`,
    rough: 'roughnessFactor = mix(roughnessFactor, 0.35, (1.0 - smoothstep(0.2, 1.6, vPos.y)));', // 젖은 물가
    finish: /* glsl */ `
      if (vPos.y < 3.0) {
        // 물속: 깊을수록 물 색에 잠긴다. 밀려왔다 빠지는 거품이 물가를 따라 움직인다
        float depth = max(-vPos.y, 0.0);
        outgoingLight = mix(${DEEP_WATER} + vec3(0.0, 0.05, 0.05) * exp(-depth * 0.5), outgoingLight, exp(-depth * 0.9));
        float swell = sin(uTime * 0.55 + texture2D(uNoise, vPos.xz * 0.004).b * 14.0);
        float reach = 0.25 + swell * 0.45;
        float lace = texture2D(uNoise, vPos.xz * 0.05 + uTime * 0.006).a * 0.6 + texture2D(uNoise, vPos.xz * 0.17 - uTime * 0.01).a * 0.5;
        float foam = smoothstep(reach + 0.15, reach - 0.1, vPos.y) * smoothstep(-3.2, -0.1, vPos.y);
        foam *= smoothstep(0.72 - foam * 0.4, 0.95 - foam * 0.3, lace + 0.15);
        outgoingLight = mix(outgoingLight, uSunLight * 0.11 + vec3(0.16, 0.15, 0.2), foam * 0.85);
      }`,
  });
}

export function roadMaterial(): THREE.Material {
  return surface(new THREE.MeshStandardMaterial({ roughness: 0.8 }), {
    key: 'road',
    varying: 'varying vec2 vLane;\n',
    attribute: 'attribute vec2 lane;\n',
    assign: 'vLane = lane;',
    color: /* glsl */ `
      float grain = detail(vPos.xz, 14.0);
      float worn = detail(vPos.xz, 0.2);
      vec3 road = vec3(0.066, 0.062, 0.064) * (0.7 + 0.6 * grain) * (0.8 + 0.4 * worn);
      // 바퀴가 지나다닌 자리는 살짝 반들거린다
      float track = exp(-pow((abs(abs(vLane.x) - 2.75) - 0.85) * 2.2, 2.0));
      road *= 1.0 - 0.22 * track;
      // 길게 이어진 균열 보수 자국
      float crack = detail(vec2(vLane.x * 0.8 + worn * 2.0, vLane.y * 0.07), 1.0);
      road *= 1.0 - 0.45 * (1.0 - smoothstep(0.0, 0.025, abs(crack - 0.5)));
      float aa = fwidth(vLane.x) + 0.002;
      float thin = 0.06 / max(0.06, aa * 0.6);
      float dashAa = fwidth(vLane.y) + 0.01;
      float dash = smoothstep(-dashAa, dashAa, abs(mod(vLane.y, 12.0) - 6.0) - 3.5);
      float center = (1.0 - smoothstep(0.07 - aa, 0.07 + aa, abs(vLane.x))) * mix(dash, 0.42, smoothstep(2.0, 6.0, dashAa));
      float edge = 1.0 - smoothstep(0.075 - aa, 0.075 + aa, abs(abs(vLane.x) - 5.2));
      float chipped = 0.55 + 0.45 * smoothstep(0.25, 0.5, grain);
      road = mix(road, vec3(0.78, 0.50, 0.12), center * thin * chipped);
      road = mix(road, vec3(0.70, 0.67, 0.62), edge * thin * chipped);
      diffuseColor.rgb = road;`,
    rough: 'roughnessFactor = mix(0.86, 0.6, track) - 0.08 * worn;',
    bump: /* glsl */ `
      {
        vec2 b = (texture2D(uNoise, vPos.xz * 0.9).rg - 0.5) * 0.22 + (texture2D(uNoise, vPos.xz * 0.06).rg - 0.5) * 0.05;
        normal = normalize(normal + (viewMatrix * vec4(-b.x, 0.0, -b.y, 0.0)).xyz);
      }`,
  });
}

/** 잎: 바람에 흔들리고 햇빛이 비친다 */
export function leafMaterial(): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, envMapIntensity: 0.9 });
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime; varying vec3 vLeaf;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vLeaf = position;
        #ifdef USE_INSTANCING
          float ph = instanceMatrix[3].x * 0.31 + instanceMatrix[3].z * 0.17;
          float sway = max(position.y - 1.0, 0.0);
          transformed.x += (sin(uTime * 1.3 + ph) * 0.010 + sin(uTime * 3.1 + ph * 2.0 + position.z) * 0.006) * sway;
          transformed.z += sin(uTime * 1.7 + ph * 1.4 + position.x) * 0.008 * sway;
        #endif`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLeaf;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float clump = texture2D(uNoise, vLeaf.xz * 0.35 + vLeaf.y * 0.21).a;
        diffuseColor.rgb *= 0.5 + clump;`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          vec3 k = vec3(texture2D(uNoise, vLeaf.xy * 0.45).rg, texture2D(uNoise, vLeaf.zy * 0.45).r) - 0.5;
          normal = normalize(normal + k * 1.1);
        }`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${translucent('diffuseColor.rgb * vec3(1.5, 1.2, 0.6)', '0.8 * clump')}`);
  };
  return inAir(mat);
}
