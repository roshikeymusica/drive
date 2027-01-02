import * as THREE from 'three';
import { TUNNEL_GLSL, inAir } from './atmosphere';
import { BOARDS } from './boards';
import { BORE_TOP, EDGE_LINE, INSIDE_HALF, LANE_WIDTH } from './gen/width';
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
  float detail(vec2 g, float f) {
    float blur = (fwidth(g.x) + fwidth(g.y)) * f;
    return blur < 1.0 ? mix(wnoise(g, f), 0.5, smoothstep(0.3, 1.0, blur)) : 0.5;
  }
`;

/** 얇은 잎을 뚫고 나오는 햇빛. 해를 마주 볼 때 잎 가장자리가 빛난다. */
export const translucent = (color: string, amount: string) => /* glsl */ `
  {
    vec3 sunView = normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz);
    float through = pow(max(dot(normalize(vViewPosition), -sunView), 0.0), 3.0);
    // directLight.color 에는 그림자가 이미 반영돼 있다
    reflectedLight.directDiffuse += directLight.color * (${color}) * (${amount}) * (0.06 + 0.5 * through);
  }`;

/** dark 만큼 바깥 빛을 줄이고 터널 조명을 더한다 */
const INDOORS = (dark: string, at: string) => /* glsl */ `
  {
    float open = 1.0 - (${dark}) * 0.985;
    reflectedLight.directDiffuse *= open; reflectedLight.directSpecular *= open;
    reflectedLight.indirectDiffuse *= open; reflectedLight.indirectSpecular *= open;
    reflectedLight.indirectDiffuse += diffuseColor.rgb * tunnelLamps(${at}, (vec4(normal, 0.0) * viewMatrix).xyz) * 0.55 * (${dark});
  }`;

interface Parts { key: string; uniforms?: Record<string, THREE.IUniform>; pars?: string; varying?: string; attribute?: string; assign?: string; color: string; bump: string; rough?: string; finish?: string; fog?: string; lights?: string }

function surface(mat: THREE.MeshStandardMaterial, p: Parts): THREE.MeshStandardMaterial {
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uOrigin: originUniform }, p.uniforms);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vPos;\n${p.attribute ?? ''}${p.varying ?? ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvPos = (modelMatrix * vec4(position, 1.0)).xyz;\n${p.assign ?? ''}`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\n${p.varying ?? ''}`)
      .replace('void main() {', `${NOISE}\n${p.pars ?? ''}\nvoid main() {`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${p.color}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${p.rough ?? ''}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${p.bump}`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${p.lights ?? ''}`)
      .replace('#include <opaque_fragment>', `${p.finish ?? ''}\n#include <opaque_fragment>`)
      .replace('#include <fog_fragment>', p.fog ?? '#include <fog_fragment>');
  };
  mat.customProgramCacheKey = () => p.key;
  return inAir(mat);
}

const blank = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
blank.needsUpdate = true;
const slope = { uSlope: { value: blank as THREE.Texture }, uSlopeNormal: { value: blank as THREE.Texture }, uSlopeOn: { value: 0 }, uSlopeFine: { value: 1 } };
/** 낮은 품질에서는 바위의 잔무늬를 겹치지 않는다 */
export function setSlopeDetail(detail: number): void {
  slope.uSlopeFine.value = detail < 0.7 ? 0 : 1;
}
/** 산비탈과 바닷가 절벽에 입힐 바위 그림 */
export function setSlopeTextures({ color, normal }: RoadTextures): void {
  for (const t of [color, normal]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.needsUpdate = true;
  }
  slope.uSlope.value = color;
  slope.uSlopeNormal.value = normal;
  slope.uSlopeOn.value = 1;
}

/** tunnel 이면 터널이 지나는 자리를 비운다 */
export function groundMaterial(tunnel = false): THREE.Material {
  return surface(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }), {
    key: tunnel ? 'ground-tunnel' : 'ground',
    uniforms: slope,
    pars: 'uniform sampler2D uSlope, uSlopeNormal; uniform float uSlopeOn, uSlopeFine;',
    ...(tunnel && { varying: 'varying vec2 vBore;\n', attribute: 'attribute vec2 bore;\n', assign: 'vBore = bore;' }),
    // 물속 땅은 바다와 같은 농도의 안개를 써야 윤곽이 비쳐 보이지 않는다
    fog: 'float wet = smoothstep(0.0, -1.5, vPos.y); gl_FragColor.rgb = applyFog(gl_FragColor.rgb, vFogView, mix(1.0, 0.45, wet), 1.0 - wet);',
    color: /* glsl */ `
      ${tunnel ? `if (abs(vBore.x) < ${(INSIDE_HALF - 0.05).toFixed(2)} && vBore.y > -0.05 && vBore.y < ${BORE_TOP.toFixed(2)}) discard;` : ''}
      vec3 up = normalize((vec4(normalize(vNormal), 0.0) * viewMatrix).xyz);
      float steep = 1.0 - smoothstep(0.62, 0.84, up.y);
      float n = detail(vPos.xz, 0.05) * 0.35 + detail(vPos.xz, 0.4) * 0.3 + detail(vPos.xz, 3.0) * 0.35;
      // 바위에는 가로로 쌓인 층 무늬. 바위 사진이 오면 쓰지 않는다
      float strata = vPos.y * 0.9 + n * 1.6;
      float layer = uSlopeOn > 0.5 ? 0.5 : detail(vec2(strata, (vPos.x + vPos.z) * 0.08), 1.0) * 0.6 + detail(vec2(strata * 3.7, (vPos.x - vPos.z) * 0.2), 1.0) * 0.4;
      diffuseColor.rgb *= mix(0.6 + 0.8 * n, 0.42 + 0.75 * layer + 0.4 * n, steep * (1.0 - uSlopeOn));
      // 바위 사진을 옆에서 본 두 방향(x, z)으로 입힌다. 크기가 다른 것을 겹쳐 반복을 숨긴다
      vec3 rockBump = vec3(0.0);
      // 얼마나 흐린 단계를 읽을지 직접 정한다. 가로세로의 평균이라 비스듬한 면도 덜 뭉개지고, 분기 안에서도 안전하다
      vec3 mx = dFdx(vPos), my = dFdy(vPos);
      float texels = float(textureSize(uSlope, 0).x) * 0.05;
      float lg = log2(texels) + 0.25 * log2(dot(mx.zy, mx.zy) * dot(my.zy, my.zy) + 1e-12);
      float lh = log2(texels) + 0.25 * log2(dot(mx.xy, mx.xy) * dot(my.xy, my.xy) + 1e-12);
      if (uSlopeOn * steep > 0.02) {
        // 두 방향이 섞이는 좁은 띠를 빼면 한쪽만 읽는다
        vec2 w = pow(abs(up.xz), vec2(8.0)); w = clamp(w / (w.x + w.y + 1e-5) * 1.3 - 0.15, 0.0, 1.0); w /= w.x + w.y;
        vec3 stone = vec3(0.0);
        vec2 org = mod(uOrigin, 1000.0);
        float sag = wnoise(vPos.xz, 0.035) * 5.0; // 지층이 자로 그은 듯 곧지 않게 휜다
        float close = uSlopeFine * (1.0 - smoothstep(55.0, 95.0, length(vViewPosition))); // 잔무늬는 가까이에서만 읽는다
        if (w.x > 0.0) {
          vec2 q = vec2(vPos.z + org.y, vPos.y + sag);
          vec3 c = textureLod(uSlope, q * 0.05, lg).rgb;
          vec2 k = (textureLod(uSlopeNormal, q * 0.05, lg).rg * 2.0 - 1.0) * 1.4;
          if (close > 0.0) {
            c = mix(c, textureLod(uSlope, q * 0.16, lg + 1.68).rgb * (c.g * 2.6 + 0.35), close);
            k += (textureLod(uSlopeNormal, q * 0.16, lg + 1.68).rg * 2.0 - 1.0) * close;
          }
          stone += w.x * c;
          rockBump += w.x * vec3(0.0, k.y, k.x);
        }
        if (w.y > 0.0) {
          vec2 q = vec2(vPos.x + org.x, vPos.y + sag);
          vec3 c = textureLod(uSlope, q * 0.05, lh).rgb;
          vec2 k = (textureLod(uSlopeNormal, q * 0.05, lh).rg * 2.0 - 1.0) * 1.4;
          if (close > 0.0) {
            c = mix(c, textureLod(uSlope, q * 0.16, lh + 1.68).rgb * (c.g * 2.6 + 0.35), close);
            k += (textureLod(uSlopeNormal, q * 0.16, lh + 1.68).rg * 2.0 - 1.0) * close;
          }
          stone += w.y * c;
          rockBump += w.y * vec3(k.x, k.y, 0.0);
        }
        // 정점 색(흙, 바위, 젖은 땅)의 밝기는 따르고 색은 사진 쪽으로
        float tone = dot(diffuseColor.rgb, vec3(0.33));
        stone = mix(vec3(dot(stone, vec3(0.35, 0.45, 0.2))), stone, 0.62);
        diffuseColor.rgb = mix(diffuseColor.rgb, stone * vec3(0.86, 0.78, 0.70) * (0.35 + 3.9 * tone), steep * 0.94);
      }`,
    bump: /* glsl */ `
      {
        vec2 b = (texture2D(uNoise, vPos.xz * 0.05).rg - 0.5) * 0.7 + (texture2D(uNoise, vPos.xz * 0.37).rg - 0.5) * 0.6;
        // 절벽은 위에서 내려다본 무늬가 늘어나니 옆에서 본 무늬를 쓴다
        vec2 c = uSlopeOn > 0.5 ? vec2(0.0) : (texture2D(uNoise, vec2(vPos.x + vPos.z, vPos.y * 1.6) * 0.06).rg - 0.5) * 1.9;
        vec3 w = normalize(up + mix(vec3(-b.x, 0.0, -b.y), vec3(-c.x * 0.6, -c.y, -c.x * 0.6), steep));
        w = mix(w, normalize(up + rockBump * 0.85), steep * uSlopeOn);
        normal = normalize((viewMatrix * vec4(w, 0.0)).xyz);
      }`,
    rough: 'roughnessFactor = mix(roughnessFactor, 0.35, (1.0 - smoothstep(0.2, 1.6, vPos.y))) - 0.25 * uWet;\ndiffuseColor.rgb *= 1.0 - 0.3 * uWet;', // 젖은 물가와 비에 젖은 땅
    finish: /* glsl */ `
      if (vPos.y < 3.0) {
        // 물속: 깊을수록 물 색에 잠긴다. 밀려왔다 빠지는 거품이 물가를 따라 움직인다
        float depth = max(-vPos.y, 0.0);
        outgoingLight = mix(${DEEP_WATER} + uDim * vec3(0.0, 0.05, 0.05) * exp(-depth * 0.5), outgoingLight, exp(-depth * 0.9));
        float swell = sin(uTime * 0.55 + texture2D(uNoise, vPos.xz * 0.004).b * 14.0);
        float reach = 0.25 + swell * 0.45;
        float lace = texture2D(uNoise, vPos.xz * 0.05 + uTime * 0.006).a * 0.6 + texture2D(uNoise, vPos.xz * 0.17 - uTime * 0.01).a * 0.5;
        float foam = smoothstep(reach + 0.15, reach - 0.1, vPos.y) * smoothstep(-3.2, -0.1, vPos.y);
        foam *= smoothstep(0.72 - foam * 0.4, 0.95 - foam * 0.3, lace + 0.15);
        outgoingLight = mix(outgoingLight, uSunLight * 0.11 + uDim * vec3(0.16, 0.15, 0.2), foam * 0.85);
      }`,
  });
}

/** 포장 그림. 도착하기 전에는 계산한 무늬만 쓴다 */
const asphalt = { uAsphalt: { value: blank as THREE.Texture }, uAsphaltNormal: { value: blank as THREE.Texture }, uAsphaltOn: { value: 0 } };
export interface RoadTextures { color: THREE.Texture; normal: THREE.Texture }
export function setRoadTextures({ color, normal }: RoadTextures): void {
  for (const t of [color, normal]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    t.needsUpdate = true;
  }
  asphalt.uAsphalt.value = color;
  asphalt.uAsphaltNormal.value = normal;
  asphalt.uAsphaltOn.value = 1;
}

/** tunnel 이면 터널 속의 길: 바깥 빛이 줄고 천장 조명이 비친다 */
export function roadMaterial(tunnel = false): THREE.Material {
  return surface(new THREE.MeshStandardMaterial({ roughness: 0.8 }), {
    key: tunnel ? 'road-tunnel' : 'road',
    uniforms: asphalt,
    pars: `uniform sampler2D uAsphalt, uAsphaltNormal; uniform float uAsphaltOn;${tunnel ? TUNNEL_GLSL : ''}`,
    varying: `varying vec2 vLane;\n${tunnel ? 'varying vec2 vCover;\n' : ''}`,
    attribute: `attribute vec2 lane;\n${tunnel ? 'attribute vec2 cover;\n' : ''}`,
    assign: tunnel ? 'vLane = lane; vCover = cover;' : 'vLane = lane;',
    ...(tunnel && { lights: INDOORS('vCover.x', 'vec3(vLane.x, 0.0, vCover.y * 8.0)') }),
    color: /* glsl */ `
      float grain = uAsphaltOn > 0.5 ? 0.5 : detail(vPos.xz, 14.0);
      float worn = detail(vPos.xz, 0.2);
      vec3 road = vec3(0.066, 0.062, 0.064) * (0.7 + 0.6 * grain) * (0.8 + 0.4 * worn);
      // 진짜 아스팔트 그림(2m 마다 반복). 크기와 방향이 다른 것을 겹쳐 반복이 눈에 띄지 않게 한다
      vec2 tile = vPos.xz * 0.5 + fract(uOrigin * 0.5);
      vec2 wide = mat2(0.6, 0.8, -0.8, 0.6) * vLane * 0.13;
      vec3 stone = texture2D(uAsphalt, tile).rgb / 3.0;
      float patchy = dot(texture2D(uAsphalt, wide).rgb, vec3(1.0)) / 0.56;
      road = mix(road, stone * (0.55 + 0.45 * patchy) * (0.78 + 0.44 * worn), uAsphaltOn);
      // 차선 페인트는 돌이 튀어나온 곳부터 닳는다
      grain = mix(grain, clamp(dot(stone, vec3(5.4)) * 0.55, 0.0, 1.0), uAsphaltOn);
      // 바퀴가 지나다닌 자리는 살짝 반들거린다
      const float LANE = ${LANE_WIDTH.toFixed(2)}, EDGE = ${EDGE_LINE.toFixed(2)};
      float side = abs(vLane.x);
      float track = exp(-pow((abs(mod(side, LANE) - LANE * 0.5) - 0.85) * 2.2, 2.0)) * (1.0 - step(EDGE, side));
      road *= 1.0 - 0.22 * track;
      // 길게 이어진 균열 보수 자국
      float crack = detail(vec2(vLane.x * 0.8 + worn * 2.0, vLane.y * 0.07), 1.0);
      road *= 1.0 - 0.45 * (1.0 - smoothstep(0.0, 0.025, abs(crack - 0.5)));
      float aa = fwidth(vLane.x) + 0.002;
      float thin = 0.06 / max(0.06, aa * 0.6);
      float dashAa = fwidth(vLane.y) + 0.01;
      float dash = smoothstep(-dashAa, dashAa, abs(mod(vLane.y, 12.0) - 6.0) - 3.5);
      // 가운데는 노란 두 줄, 차로 사이는 흰 점선, 바깥쪽은 흰 실선
      float center = 1.0 - smoothstep(0.07 - aa, 0.07 + aa, abs(side - 0.16));
      float between = min(abs(side - LANE), abs(side - LANE * 2.0));
      float split = (1.0 - smoothstep(0.07 - aa, 0.07 + aa, between)) * mix(dash, 0.42, smoothstep(2.0, 6.0, dashAa));
      float edge = max(split, 1.0 - smoothstep(0.075 - aa, 0.075 + aa, abs(side - EDGE)));
      float chipped = 0.55 + 0.45 * smoothstep(0.25, 0.5, grain);
      road = mix(road, vec3(0.78, 0.50, 0.12), center * thin * chipped);
      road = mix(road, vec3(0.70, 0.67, 0.62), edge * thin * chipped);
      // 비에 젖은 길은 어둡고, 군데군데 물이 고여 하늘이 비친다
      float wet = uWet${tunnel ? ' * (1.0 - vCover.x)' : ''};
      float pool = wet * smoothstep(0.45, 0.75, wnoise(vPos.xz, 0.11) * 0.6 + worn * 0.4);
      diffuseColor.rgb = road * (1.0 - 0.42 * wet);`,
    rough: 'roughnessFactor = mix(mix(0.86, 0.95 - 0.25 * grain, uAsphaltOn), 0.6, track * 0.8) - 0.08 * worn;\nroughnessFactor = mix(roughnessFactor, mix(0.4, 0.1, pool), wet);',
    bump: /* glsl */ `
      {
        vec2 b = (texture2D(uNoise, vPos.xz * 0.9).rg - 0.5) * 0.22 + (texture2D(uNoise, vPos.xz * 0.06).rg - 0.5) * 0.05;
        vec2 k = (texture2D(uAsphaltNormal, tile).rg * 2.0 - 1.0) * vec2(1.0, -1.0);
        b = mix(b, b * 0.3 - k * 0.9, uAsphaltOn) * (1.0 - wet * mix(0.55, 0.95, pool));
        normal = normalize(normal + (viewMatrix * vec4(-b.x, 0.0, -b.y, 0.0)).xyz);
      }`,
  });
}

const GLOW = `#include <emissivemap_fragment>
      { float glow = 1.0 - texture2D(roughnessMap, vRoughnessMapUv).r; totalEmissiveRadiance += diffuseColor.rgb * (glow * glow * 22.0 + glow * 0.5); }`;

/** 도로 시설. 그림의 빨강(ORM 의 R)이 낮은 곳은 스스로 빛난다: 가로등, 반사판 */
export function roadsideMaterial(mat: THREE.MeshStandardMaterial): THREE.Material {
  mat.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', GLOW);
  };
  mat.customProgramCacheKey = () => 'roadside';
  return inAir(mat);
}

/** 터널 속. 인스턴스 색의 빨강과 초록이 조각 앞뒤 끝에 드는 바깥 빛이다 */
export function boreMaterial(src: THREE.MeshStandardMaterial): THREE.Material {
  const mat = src.clone();
  mat.userData = {};
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vAt; varying float vDay;')
      .replace('#include <color_vertex>', `
        vColor = vec4(1.0);
        #ifdef USE_COLOR
          vColor.rgb = color.rgb;
        #endif
        vAt = position; vDay = mix(instanceColor.r, instanceColor.g, clamp(position.z / 8.0, 0.0, 1.0));`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vAt; varying float vDay;\n${TUNNEL_GLSL}`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${INDOORS('1.0 - min(vDay, 1.0)', 'vAt')}`)
      .replace('#include <emissivemap_fragment>', GLOW);
  };
  mat.customProgramCacheKey = () => 'bore';
  return inAir(mat);
}

/** 전깃줄. 멀어서 한 픽셀보다 가늘어지면 굵기는 지키고 대신 옅게 해서 점점이 끊기지 않게 한다 */
export function wireMaterial(): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({ color: 0x0b0b0c, roughness: 0.7, transparent: true, depthWrite: false });
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float thick; varying float vThin;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          #ifdef USE_INSTANCING
            vec4 eye = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          #else
            vec4 eye = modelViewMatrix * vec4(position, 1.0);
          #endif
          float least = length(eye.xyz) / (projectionMatrix[1][1] * 1000.0);
          vThin = min(1.0, thick / least);
          transformed += normal * max(0.0, least - thick);
        }`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vThin;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vThin;');
  };
  mat.customProgramCacheKey = () => 'wire';
  return inAir(mat);
}

const SWAY = /* glsl */ `
  #ifdef USE_INSTANCING
    float ph = instanceMatrix[3].x * 0.31 + instanceMatrix[3].z * 0.17;
    float sway = max(position.y - 1.0, 0.0);
    transformed.x += (sin(uTime * 1.3 + ph) * 0.010 + sin(uTime * 3.1 + ph * 2.0 + position.z) * 0.006) * sway;
    transformed.z += sin(uTime * 1.7 + ph * 1.4 + position.x) * 0.008 * sway;
  #endif`;

// 잎 그림은 멀어져 흐려지면 구멍으로 사라진다. 흐려진 만큼 진하게 해서 숱을 지킨다
const keepAlpha = (size: string) => `{ vec2 px = fwidth(vMapUv) * ${size}; diffuseColor.a *= 1.0 + clamp(log2(max(max(px.x, px.y), 1.0)), 0.0, 5.0) * 0.28; }`;

const cutouts: THREE.Material[] = [];
let smooth = false;
/** 계단 현상 제거(MSAA)가 켜져 있으면 잎 가장자리도 부드럽게 한다 */
export function setLeafSmoothing(on: boolean): void {
  smooth = on;
  for (const m of cutouts) {
    if (m.alphaToCoverage === on) continue;
    m.alphaToCoverage = on;
    m.needsUpdate = true;
  }
}

/** 나무와 덤불. 그림의 위쪽 2/3 는 잎 뭉치, 아래는 껍질이다 */
export function foliageMaterial(mat: THREE.MeshStandardMaterial): THREE.Material {
  return leafy(mat, true);
}
/** 중간과 먼 거리용. 눈에 안 띄는 요철 계산을 뺀다 */
export function plainFoliage(mat: THREE.MeshStandardMaterial): THREE.Material {
  const copy = mat.clone();
  copy.normalMap = null;
  copy.userData = {};
  return leafy(copy, false);
}

function leafy(mat: THREE.MeshStandardMaterial, bumpy: boolean): THREE.Material {
  mat.alphaTest = 0.4;
  mat.side = THREE.DoubleSide;
  mat.roughness = 0.82;
  mat.metalness = 0;
  mat.envMapIntensity = 1.2;
  mat.alphaToCoverage = smooth;
  cutouts.push(mat);
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        ${SWAY}
        if (vMapUv.y < 0.6667) { // 잎 뭉치의 끝이 잘게 떨린다
          float tip = 1.0 - fract(vMapUv.y * 3.0);
          transformed += objectNormal * sin(uTime * 4.7 + position.x * 5.0 + position.z * 4.0) * 0.022 * tip;
        }`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
        float leaf = step(vMapUv.y, 0.6667);
        ${keepAlpha('vec2(2048.0, 1536.0)')}`)
      // 잎은 앞뒤가 같은 쪽으로 빛나야 수관이 둥글게 보인다
      .replace('#include <normal_fragment_begin>', `vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;
        ${bumpy ? 'mat3 tbn = getTangentFrame(-vViewPosition, normal, vNormalMapUv);' : ''}`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${translucent('diffuseColor.rgb * vec3(1.9, 1.5, 0.7)', '1.15 * leaf * vColor.r')}`);
  };
  mat.customProgramCacheKey = () => (bumpy ? 'foliage' : 'foliage-far');
  return inAir(mat);
}

/** 먼 나무. 네모 한 장이 늘 카메라를 보고, 보는 방향에 맞는 그림을 고른다. 인스턴스 색 = (밝기, 나무 종류) */
export function billboardMaterial(mat: THREE.MeshStandardMaterial): THREE.Material {
  mat.alphaTest = 0.4;
  mat.roughness = 0.85;
  mat.metalness = 0;
  mat.envMapIntensity = 1.2;
  mat.alphaToCoverage = smooth;
  cutouts.push(mat);
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vRight; varying vec3 vToward;
        const vec2 BOARDS[4] = vec2[4](${BOARDS.map(([w, h]) => `vec2(${w}, ${h})`).join(', ')});`)
      .replace('#include <color_vertex>', 'vColor = vec4(vec3(instanceColor.r), 1.0);')
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        int kind = int(instanceColor.g + 0.5);
        vec3 stand = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
        vec3 toward = normalize(vec3(cameraPosition.x - stand.x, 0.0, cameraPosition.z - stand.z));
        vec2 axis = normalize(vec2(instanceMatrix[0].x, -instanceMatrix[0].z)); // (cos, sin)
        float turn = atan(axis.x * toward.x - axis.y * toward.z, axis.y * toward.x + axis.x * toward.z);
        float side = mod(floor(turn / 1.5707963 + 0.5), 4.0);
        vMapUv = (vec2(side, float(kind)) + vec2(position.x + 0.5, 1.0 - position.y)) / 4.0;
        vNormalMapUv = vMapUv;
        vRight = vec3(toward.z, 0.0, -toward.x); vToward = toward;`)
      .replace('#include <project_vertex>', `
        vec2 big = BOARDS[kind] * vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));
        vec4 mvPosition = viewMatrix * vec4(stand + vRight * position.x * big.x + vec3(0.0, position.y * big.y, 0.0), 1.0);
        gl_Position = projectionMatrix * mvPosition;`)
      .replace('#include <worldpos_vertex>', 'vec4 worldPosition = vec4(stand + vRight * position.x * big.x + vec3(0.0, position.y * big.y, 0.0), 1.0);');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vRight; varying vec3 vToward;')
      .replace('#include <map_fragment>', `#include <map_fragment>\n${keepAlpha('vec2(1024.0)')}`)
      .replace('#include <normal_fragment_begin>', 'vec3 normal = vec3(0.0, 0.0, 1.0); vec3 nonPerturbedNormal = normal;')
      .replace('#include <normal_fragment_maps>', `
        vec3 n = texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0;
        normal = normalize((viewMatrix * vec4(vRight * n.x + vec3(0.0, n.y, 0.0) + vToward * n.z, 0.0)).xyz);`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${translucent('diffuseColor.rgb * vec3(1.9, 1.5, 0.7)', '0.8')}`);
  };
  mat.customProgramCacheKey = () => 'billboard';
  return inAir(mat);
}

/** 바위와 절벽 */
export function stoneMaterial(mat: THREE.MeshStandardMaterial): THREE.Material {
  mat.metalness = 0;
  mat.roughness = 0.92;
  if (mat.name === 'cliff') mat.color.setRGB(2.1, 2.0, 1.9); // 산비탈과 색을 맞춘다
  return inAir(mat);
}

/** 임시 모형의 잎: 바람에 흔들리고 햇빛이 비친다. far 는 인스턴스 색의 첫 칸만 밝기로 쓴다 */
export function leafMaterial(far = false): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, envMapIntensity: 0.9 });
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime; varying vec3 vLeaf;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvLeaf = position;\n${SWAY}`);
    if (far) s.vertexShader = s.vertexShader.replace('#include <color_vertex>', 'vColor = vec4(color * instanceColor.r, 1.0);');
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
  mat.customProgramCacheKey = () => (far ? 'leaf-far' : 'leaf');
  return inAir(mat);
}
