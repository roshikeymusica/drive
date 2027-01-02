import * as THREE from 'three';
import { ATMOSPHERE_GLSL, shared } from './atmosphere';

/** 깊은 물 색. 물속 땅이 깊어질수록 이 색이 된다(ground 재질과 같이 쓴다) */
export const DEEP_WATER = '(vec3(0.022, 0.050, 0.062) * uDim)';

/**
 * 바다는 두 겹이다. 아래 겹은 깊은 물 색, 위 겹은 하늘 반사와 햇빛 반짝임.
 * 그 사이로 얕은 땅과 거품이 비쳐 보인다.
 */
export class Sea {
  readonly group = new THREE.Group();

  constructor() {
    const plane = new THREE.PlaneGeometry(11000, 11000).rotateX(-Math.PI / 2);
    const vertexShader = `varying vec3 vWorld; varying vec3 vView;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz;
        vec4 mv = viewMatrix * w; vView = mv.xyz; gl_Position = projectionMatrix * mv;
      }`;
    const deep = new THREE.Mesh(plane, new THREE.ShaderMaterial({
      uniforms: { ...shared }, vertexShader,
      fragmentShader: `varying vec3 vWorld; varying vec3 vView; ${ATMOSPHERE_GLSL}
        void main() { gl_FragColor = vec4(applyFog(${DEEP_WATER}, vView, 0.45, 0.0), 1.0); }`,
    }));
    deep.position.y = -10;

    const surface = new THREE.Mesh(plane, new THREE.ShaderMaterial({
      uniforms: { ...shared }, vertexShader,
      transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      fragmentShader: /* glsl */ `
        varying vec3 vWorld; varying vec3 vView;
        ${ATMOSPHERE_GLSL}
        // 타일 크기가 모두 1000m 의 약수라서 원점이 옮겨져도(1000m 단위) 물결이 튀지 않는다
        vec2 wave(vec2 g, vec2 k, vec2 flow) {
          vec2 uv = vec2(g.x * k.x - g.y * k.y, g.x * k.y + g.y * k.x) / 1000.0 + flow * uTime;
          vec2 s = texture2D(uNoise, uv).rg * 2.0 - 1.0;
          return vec2(s.x * k.x + s.y * k.y, -s.x * k.y + s.y * k.x) / length(k);
        }
        void main() {
          vec2 g = vWorld.xz;
          float dist = length(vView);
          vec2 s = wave(g, vec2(4.0, 3.0), vec2(0.0030, 0.0021)) * 0.055
                 + wave(g, vec2(13.0, -6.0), vec2(-0.011, 0.008)) * 0.085
                 + wave(g, vec2(37.0, 22.0), vec2(0.028, 0.021)) * 0.11
                 + wave(g, vec2(-61.0, 118.0), vec2(-0.07, 0.055)) * 0.12;
          float gust = texture2D(uNoise, g * 0.002 + uTime * 0.0012).b;
          s *= mix(0.55, 1.25, gust);
          vec3 n = normalize(vec3(-s.x, 1.0, -s.y));
          vec3 v = normalize((vec4(-vView, 0.0) * viewMatrix).xyz);
          // 멀리서는 잔물결이 안 보이는 대신 반사가 넓게 퍼진다
          float far = smoothstep(60.0, 1400.0, dist);
          float nv = max(dot(n, v), 0.02);
          float fresnel = 0.02 + 0.98 * pow(1.0 - mix(nv, max(nv, 0.16), far), 5.0);
          vec3 r = reflect(-v, n); r.y = abs(r.y) + 0.02 + far * 0.06;
          vec3 color = skyColor(normalize(r)) * fresnel;
          // 햇빛 반짝임
          vec3 h = normalize(uSunDir + v);
          float rough = mix(0.085, 0.2, far); float a2 = rough * rough; a2 *= a2; a2 = mix(a2, rough * rough * 0.35, far);
          float nh = max(dot(n, h), 0.0);
          float q = nh * nh * (a2 - 1.0) + 1.0;
          float spec = a2 / (3.14159 * q * q) * (0.02 + 0.98 * pow(1.0 - max(dot(v, h), 0.0), 5.0)) / max(4.0 * nv, 0.25);
          color += uSunLight * min(spec, 30.0) * max(n.y, 0.0) * 0.55;
          // 물 안에서 올라오는 옅은 청록빛
          float crest = clamp(s.x * uSunDir.x + s.y * uSunDir.z, 0.0, 1.0);
          color += vec3(0.01, 0.045, 0.045) * uDim * (0.5 + crest * 4.0) * (1.0 - fresnel);
          float alpha = mix(0.38, 1.0, fresnel);
          vec3 fogged = applyFog(color, vView, 0.45, 0.0) - applyFog(vec3(0.0), vView, 0.45, 0.0) * (1.0 - alpha);
          gl_FragColor = vec4(fogged, alpha);
        }`,
    }));
    surface.renderOrder = 1;
    deep.frustumCulled = surface.frustumCulled = false;
    this.group.add(deep, surface);
  }
}
