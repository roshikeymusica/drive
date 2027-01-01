import * as THREE from 'three';
import { ChunkManager } from './chunkManager';
import { setOrigin } from './materials';

/** 화면에 보이는 세상 전부: 청크, 하늘, 바다, 해. 하늘과 바다는 3단계에서 제대로 바뀐다. */
const SUN_DIR = new THREE.Vector3(-0.78, 0.2, 0.6).normalize();
const FOG = new THREE.Color(0xdf9878);

export class CoastWorld {
  readonly scene = new THREE.Scene();
  readonly chunks: ChunkManager;
  private readonly sun = new THREE.DirectionalLight(0xffb27a, 4.4);
  private readonly sky = makeSky();
  private readonly sea: THREE.Mesh;

  constructor(renderer: THREE.WebGLRenderer, seed: number) {
    this.scene.fog = new THREE.Fog(FOG, 150, 2000);
    this.scene.add(this.sky);

    const skyOnly = new THREE.Scene();
    skyOnly.add(this.sky.clone());
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromScene(skyOnly, 0.02, 1, 6000).texture;
    this.scene.environmentIntensity = 0.8;
    pmrem.dispose();

    const cam = this.sun.shadow.camera;
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    cam.left = cam.bottom = -75;
    cam.right = cam.top = 75;
    cam.far = 500;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.08;
    this.scene.add(this.sun, this.sun.target);

    this.sea = new THREE.Mesh(
      new THREE.PlaneGeometry(9000, 9000).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x0d2230, roughness: 0.22, metalness: 0.1 }),
    );
    this.scene.add(this.sea);

    this.chunks = new ChunkManager(seed);
    this.scene.add(this.chunks.root);
  }

  setOrigin(x: number, z: number): void {
    setOrigin(x, z);
    this.chunks.setOrigin(x, z);
  }

  /** lx, lz 는 원점을 뺀 차 위치 */
  update(carX: number, carZ: number, lx: number, y: number, lz: number, camera: THREE.Camera): void {
    this.chunks.update(carX, carZ);
    this.sky.position.copy(camera.position);
    this.sea.position.set(lx, 0, lz);
    // 그림자 범위를 그림자 지도 한 칸 단위로 옮겨 가장자리가 어른거리지 않게 한다
    const snap = 150 / 2048 * 8;
    this.sun.target.position.set(Math.round(lx / snap) * snap, Math.round(y / snap) * snap, Math.round(lz / snap) * snap);
    this.sun.position.copy(this.sun.target.position).addScaledVector(SUN_DIR, 250);
  }
}

function makeSky(): THREE.Mesh {
  const sky = new THREE.Mesh(new THREE.SphereGeometry(5000, 48, 24), new THREE.ShaderMaterial({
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
  }));
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  return sky;
}
