import * as THREE from 'three';
import { ATMOSPHERE_GLSL, shared } from './atmosphere';

/** 하늘 돔: 계산해 둔 하늘색 + 해 + 노을빛을 받는 구름 */
export class Sky {
  readonly mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;

  constructor() {
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(5000, 48, 32), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false,
      uniforms: { ...shared, uDisc: { value: 1 } },
      vertexShader: `varying vec3 vDir;
        void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        varying vec3 vDir; uniform float uDisc;
        ${ATMOSPHERE_GLSL}
        float cover(vec2 p) {
          float n = texture2D(uNoise, p * 0.045).b * 0.55 + texture2D(uNoise, p * vec2(0.11, 0.16) + 0.3).b * 0.28
                  + texture2D(uNoise, p * vec2(0.31, 0.42) + 0.7).a * 0.17;
          return smoothstep(0.5, 0.86, n);
        }
        void main() {
          vec3 d = normalize(vDir);
          vec3 c = skyColor(d);
          float mu = dot(d, uSunDir);
          if (d.y > 0.0) {
            vec2 p = d.xz / (d.y + 0.07) + uTime * vec2(0.004, 0.002);
            float a = cover(p);
            // 해 쪽으로 조금 옮긴 곳이 얇으면 그쪽에서 빛이 들어온다
            float toward = cover(p + normalize(uSunDir.xz) * 0.35);
            float lit = clamp(0.62 - toward * 0.55 + a * 0.15, 0.0, 1.0);
            float rim = pow(max(mu, 0.0), 6.0);
            vec3 cloud = uSunLight * (0.035 + 0.05 * lit + 0.2 * rim * (1.0 - a * 0.6)) + c * 0.5;
            c = mix(c, cloud, a * 0.8 * smoothstep(0.015, 0.16, d.y));
            c += uSunLight * uDisc * (smoothstep(0.99978, 0.99984, mu) * 16.0 + pow(max(mu, 0.0), 1400.0) * 0.5) * (1.0 - a * 0.7);
          }
          gl_FragColor = vec4(min(c, 300.0), 1.0);
        }`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1;
  }

  /** 하늘이 물체를 비추는 빛. 해 자체는 따로 비추니 빼고 굽는다 */
  bakeEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
    const scene = new THREE.Scene();
    const u = this.mesh.material.uniforms.uDisc!;
    u.value = 0;
    scene.add(this.mesh);
    // 아래쪽에서 올라오는 어두운 땅빛
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(4000, 24).rotateX(-Math.PI / 2).translate(0, -60, 0),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.28, 0.2, 0.17) }),
    );
    scene.add(ground);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const tex = pmrem.fromScene(scene, 0.01, 1, 6000).texture;
    pmrem.dispose();
    ground.geometry.dispose();
    u.value = 1;
    return tex;
  }
}
