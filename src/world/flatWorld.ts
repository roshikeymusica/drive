import * as THREE from 'three';
import { hash } from '../core/random';

/** 1단계 시험장: 끝없는 평지와 곧은 도로. 2단계에서 시드로 만든 해안도로로 바뀐다. */
const ROAD_HALF = 6;
const POST_GAP = 20;
const POSTS = 45; // 앞뒤로 각각
const CELL = 18;
const CELLS = 15; // 사방으로
const SUN_DIR = new THREE.Vector3(-0.72, 0.2, 0.66).normalize();
const FOG = new THREE.Color(0xe79a78);

export class FlatWorld {
  readonly scene = new THREE.Scene();
  private readonly sun = new THREE.DirectionalLight(0xffb27a, 4.2);
  private readonly ground: THREE.Mesh;
  private readonly sky: THREE.Mesh;
  private readonly posts: THREE.InstancedMesh;
  private readonly stones: THREE.InstancedMesh;
  private readonly originX = { value: 0 };
  private lastKey = '';

  constructor(renderer: THREE.WebGLRenderer) {
    this.scene.fog = new THREE.Fog(FOG, 120, 900);
    this.sky = this.makeSky();
    this.scene.add(this.sky);

    // 하늘을 차와 바닥에 비치는 빛으로도 쓴다
    const skyOnly = new THREE.Scene();
    skyOnly.add(this.sky.clone());
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromScene(skyOnly, 0.02, 1, 3000).texture;
    this.scene.environmentIntensity = 0.75;
    pmrem.dispose();

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.left = this.sun.shadow.camera.bottom = -45;
    this.sun.shadow.camera.right = this.sun.shadow.camera.top = 45;
    this.sun.shadow.camera.far = 240;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    this.scene.add(this.sun, this.sun.target);

    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400).rotateX(-Math.PI / 2), this.groundMaterial());
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);

    const post = new THREE.BoxGeometry(0.14, 1, 0.14).translate(0, 0.5, 0);
    this.posts = new THREE.InstancedMesh(
      post,
      new THREE.MeshStandardMaterial({ color: 0xf3ece0, roughness: 0.6, emissive: 0xff7a30, emissiveIntensity: 0.15 }),
      (POSTS * 2 + 1) * 2,
    );
    const stone = new THREE.IcosahedronGeometry(1, 0);
    this.stones = new THREE.InstancedMesh(
      stone,
      new THREE.MeshStandardMaterial({ color: 0x6b5148, roughness: 0.95, flatShading: true }),
      (CELLS * 2 + 1) ** 2,
    );
    for (const m of [this.posts, this.stones]) {
      m.castShadow = m.receiveShadow = true;
      m.frustumCulled = false; // 항상 차 주변을 둘러싸고 있다
      this.scene.add(m);
    }
  }

  /** R 키: 가장 가까운 도로 위, 지금 보던 쪽을 향해 */
  recover(z: number, heading: number): { x: number; z: number; heading: number } {
    return { x: 0, z, heading: Math.cos(heading) >= 0 ? 0 : Math.PI };
  }

  update(carX: number, carZ: number, originX: number, originZ: number, camera: THREE.Camera): void {
    const lx = carX - originX;
    const lz = carZ - originZ;
    this.originX.value = originX;
    this.sky.position.copy(camera.position);
    // 무늬는 정점 위치로 그리니 바닥판을 차와 함께 옮겨도 무늬는 제자리에 있다
    this.ground.position.set(lx, 0, lz);
    this.sun.target.position.set(lx, 0, lz);
    this.sun.position.copy(this.sun.target.position).addScaledVector(SUN_DIR, 120);
    this.placeProps(carX, carZ, originX, originZ);
  }

  private placeProps(carX: number, carZ: number, ox: number, oz: number): void {
    const pz = Math.round(carZ / POST_GAP);
    const cx = Math.round(carX / CELL);
    const cz = Math.round(carZ / CELL);
    const key = `${pz},${cx},${cz},${ox},${oz}`;
    if (key === this.lastKey) return;
    this.lastKey = key;

    const m = new THREE.Matrix4();
    let n = 0;
    for (let i = -POSTS; i <= POSTS; i++) {
      for (const side of [-1, 1]) {
        m.makeTranslation(side * (ROAD_HALF + 1.2) - ox, 0, (pz + i) * POST_GAP - oz);
        this.posts.setMatrixAt(n++, m);
      }
    }
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    n = 0;
    for (let i = -CELLS; i <= CELLS; i++) {
      for (let j = -CELLS; j <= CELLS; j++) {
        const gx = cx + i;
        const gz = cz + j;
        const x = (gx + hash(1, gx, gz, 1) - 0.5) * CELL;
        const z = (gz + hash(1, gx, gz, 2) - 0.5) * CELL;
        const size = 0.12 + hash(1, gx, gz, 3) ** 4 * 0.7;
        const clear = Math.abs(x) > ROAD_HALF + 3;
        q.setFromAxisAngle(up, hash(1, gx, gz, 4) * Math.PI * 2);
        scale.set(size * 1.3, size * 0.7, size).multiplyScalar(clear ? 1 : 0);
        this.stones.setMatrixAt(n++, m.compose(pos.set(x - ox, size * 0.2, z - oz), q, scale));
      }
    }
    this.posts.instanceMatrix.needsUpdate = this.stones.instanceMatrix.needsUpdate = true;
  }

  private makeSky(): THREE.Mesh {
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: { sunDir: { value: SUN_DIR }, fogColor: { value: FOG } },
      vertexShader: `varying vec3 vDir;
        void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 sunDir; uniform vec3 fogColor; varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = max(d.y, 0.0);
          vec3 c = mix(fogColor, vec3(0.60, 0.26, 0.30), smoothstep(0.0, 0.22, h));
          c = mix(c, vec3(0.10, 0.12, 0.27), smoothstep(0.12, 0.75, h));
          float s = max(dot(d, sunDir), 0.0);
          c += vec3(1.0, 0.45, 0.14) * (pow(s, 8.0) * 0.35 + pow(s, 90.0) * 0.8);
          c += vec3(14.0, 8.0, 3.5) * smoothstep(0.9992, 0.9996, s);
          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(2000, 48, 24), material);
    sky.frustumCulled = false;
    sky.renderOrder = -1;
    return sky;
  }

  private groundMaterial(): THREE.Material {
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.92 });
    mat.onBeforeCompile = (s) => {
      s.uniforms.uOriginX = this.originX;
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vGround;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = (modelMatrix * vec4(position, 1.0)).xz;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>
          uniform float uOriginX; varying vec2 vGround;
          float h21(vec2 p) { p = fract(p * vec2(0.1031, 0.1137)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
          float noise(vec2 p) {
            p = mod(p, 1000.0); vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            vec2 j = mod(i + 1.0, 1000.0);
            return mix(mix(h21(i), h21(vec2(j.x, i.y)), f.x), mix(h21(vec2(i.x, j.y)), h21(j), f.x), f.y);
          }
          // 멀리서 자글거리지 않는 선
          float band(float d, float w) { float a = fwidth(d) + 1e-4; return 1.0 - smoothstep(w - a, w + a, abs(d)); }`)
        .replace('#include <color_fragment>', `#include <color_fragment>
          vec2 g = vGround;
          float rx = g.x + uOriginX;
          float near = 1.0 - smoothstep(0.08, 0.5, fwidth(g.x) + fwidth(g.y));
          float n = noise(g * 0.05) * 0.55 + noise(g * 0.4) * 0.3 + mix(0.5, noise(g * 4.0), near) * 0.15;
          vec3 land = mix(vec3(0.16, 0.105, 0.085), vec3(0.31, 0.21, 0.15), n);
          // 10m 눈금: 속도와 거리를 가늠하는 시험장용 선
          vec2 cell = abs(mod(g + 5.0, 10.0) - 5.0);
          vec2 aa = fwidth(g);
          float grid = max((1.0 - smoothstep(0.04, 0.04 + aa.x * 1.5, cell.x)) / (1.0 + aa.x * 12.0),
                           (1.0 - smoothstep(0.04, 0.04 + aa.y * 1.5, cell.y)) / (1.0 + aa.y * 12.0));
          land = mix(land, vec3(0.55, 0.38, 0.27), grid * 0.45);
          float grain = mix(0.5, noise(g * 14.0), near);
          vec3 road = vec3(0.055, 0.052, 0.058) * (0.75 + 0.5 * grain) * (0.85 + 0.3 * noise(g * 0.15));
          float dash = smoothstep(0.0, 0.1, abs(mod(g.y, 10.0) - 5.0) - 2.5);
          float line = max(band(rx, 0.08) * dash, band(abs(rx) - ${(ROAD_HALF - 0.45).toFixed(2)}, 0.07));
          road = mix(road, vec3(0.75, 0.70, 0.62), line * (0.7 + 0.3 * grain));
          diffuseColor.rgb = mix(land, road, band(rx, ${ROAD_HALF.toFixed(2)}));`)
        ;
    };
    return mat;
  }
}
