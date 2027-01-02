import * as THREE from 'three';
import { LOOK } from '../config/look';
import type { Quality } from '../render/quality';
import { SUN_DIR, SUN_LIGHT, setWeather, shared } from './atmosphere';
import { ChunkManager } from './chunkManager';
import { GrassField } from './grass';
import { setLeafSmoothing, setOrigin, setRoadTextures, setSlopeTextures, setSlopeDetail } from './materials';
import { Broken } from './obstacles';
import { createProps, natureProps, roadsideProps } from './props';
import { Terrain } from './gen/terrain';
import { RaceLines } from './raceLines';
import { Structures } from './structures';
import { Wreckage } from './wreckage';
import { Sea } from './sea';
import { Sky } from './sky';
import { NightLights } from './nightLights';
import { weatherOf, type Weather } from './gen/weather';

/** 화면에 보이는 세상 전부: 청크, 풀, 하늘, 바다, 해 */
export class CoastWorld {
  readonly scene = new THREE.Scene();
  readonly chunks: ChunkManager;
  readonly grass: GrassField;
  readonly structures: Structures;
  readonly broken = new Broken();
  readonly wreckage: Wreckage;
  readonly lines = new RaceLines();
  private readonly sun = new THREE.DirectionalLight();
  private readonly sky = new Sky();
  private readonly sea = new Sea();
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private baked: THREE.WebGLRenderTarget | null = null;
  private weather: Weather | null = null;
  readonly lights = new NightLights();
  private range = 75;
  private readonly props = createProps();

  constructor(private readonly renderer: THREE.WebGLRenderer, seed: number) {
    this.scene.fog = new THREE.Fog(0xffffff); // 켜져 있다는 표시일 뿐, 실제 계산은 atmosphere.ts
    this.scene.environmentIntensity = LOOK.envIntensity;
    this.scene.add(this.sea.group);

    this.setWeather(weatherOf(seed));
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.07;
    this.scene.add(this.sun, this.sun.target);

    const props = this.props;
    this.chunks = new ChunkManager(seed, props, this.broken);
    this.wreckage = new Wreckage(props);
    this.grass = new GrassField(seed);
    this.structures = new Structures(seed);
    this.lights.set(new Terrain(seed));
    this.scene.add(this.structures.root, this.chunks.root, this.chunks.scatter.root, this.grass.root, this.wreckage.group, this.lines.root);
  }

  /** 시간대와 날씨. 같으면 하늘을 다시 굽지 않는다 */
  private setWeather(next: Weather): void {
    if (this.weather?.time === next.time && this.weather.sky === next.sky) return;
    this.weather = next;
    setWeather(this.renderer, next);
    this.baked?.dispose();
    this.baked = this.sky.bakeEnvironment(this.renderer);
    this.scene.environment = this.baked.texture;
    this.scene.add(this.sky.mesh); // 굽는 동안 빠져 있었다
    const power = Math.max(SUN_LIGHT.r, SUN_LIGHT.g, SUN_LIGHT.b);
    this.sun.color.copy(SUN_LIGHT).multiplyScalar(1 / power);
    this.sun.intensity = power;
    this.right.set(0, 1, 0).cross(SUN_DIR).normalize();
    this.up.crossVectors(SUN_DIR, this.right);
  }

  get raining(): boolean {
    return this.weather?.sky === 'rain';
  }

  /** 도로 시설과 포장을 진짜 모델로 바꾼다 */
  useRoadside(model: THREE.Group): void {
    const { props, asphalt } = roadsideProps(model);
    Object.assign(this.props, props);
    if (asphalt) setRoadTextures(asphalt);
    this.chunks.refreshProps();
    this.wreckage.refreshProps();
  }

  /** 나무, 덤불, 풀, 바위, 절벽을 진짜 모델로 바꾼다 */
  useNature(model: THREE.Group): void {
    const { props, grass, slope } = natureProps(model);
    if (slope) setSlopeTextures(slope);
    Object.assign(this.props, props);
    if (grass) this.grass.setShapes(grass);
    this.chunks.refreshProps();
    this.wreckage.refreshProps();
  }

  /** 터널, 다리, 집, 등대, 휴게소를 진짜 모델로 바꾼다 */
  useStructures(model: THREE.Group): void {
    this.structures.use(model);
  }

  setQuality(q: Quality): void {
    setLeafSmoothing(q.msaa > 0);
    this.chunks.scatter.setDetail(q.modelDetail);
    this.structures.setDetail(q.modelDetail);
    setSlopeDetail(q.modelDetail);
    this.sun.castShadow = q.shadows;
    this.range = q.shadowRange;
    const s = this.sun.shadow;
    s.mapSize.set(q.shadowSize, q.shadowSize);
    s.map?.dispose();
    s.map = null;
    s.camera.left = s.camera.bottom = -q.shadowRange;
    s.camera.right = s.camera.top = q.shadowRange;
    s.camera.far = 700;
    s.camera.updateProjectionMatrix();
    this.grass.setQuality(q.grassRange, q.grassAmount);
  }

  /** walled 면 레이스용 맵: 양쪽 가드레일과 출발선, 결승선이 있다. finish 는 결승선의 z */
  setSeed(seed: number, walled = false, finish: number | null = null): void {
    this.broken.clear();
    this.wreckage.clear();
    this.chunks.setSeed(seed, walled, finish);
    const terrain = new Terrain(seed, walled, finish);
    this.setWeather(terrain.road.weather);
    this.lights.set(terrain);
    this.lines.set(walled ? terrain : null);
    this.grass.setSeed(seed);
    this.structures.setSeed(seed);
  }

  /** 레이스 맵의 결승선만 옮긴다. 출발하기 전에만 부른다 */
  setFinish(terrain: Terrain): void {
    this.chunks.setFinish(terrain.road.finish);
    this.lines.set(terrain);
  }

  setOrigin(x: number, z: number): void {
    setOrigin(x, z);
    this.chunks.setOrigin(x, z);
    this.grass.setOrigin(x, z);
    this.wreckage.setOrigin(x, z);
    this.lines.setOrigin(x, z);
  }

  /** lx, lz 는 원점을 뺀 차 위치. ahead 는 미리 만들어 둘 곳 */
  update(carX: number, carZ: number, lx: number, y: number, lz: number, camera: THREE.Camera, dt: number, ahead: { x: number; z: number } | null = null): void {
    shared.uTime.value = (shared.uTime.value + dt) % 10000;
    this.chunks.update(carX, carZ, ahead);
    this.grass.update(carX, carZ, ahead);
    this.sky.mesh.position.copy(camera.position);
    this.sea.group.position.set(lx, 0, lz);

    // 그림자는 보고 있는 앞쪽에 더 많이 쓴다
    camera.getWorldDirection(this.forward);
    const t = this.sun.target.position.set(lx, y, lz).addScaledVector(this.forward.setY(0).normalize(), this.range * 0.55);
    // 그림자 지도 한 칸 단위로만 옮겨서 가장자리가 어른거리지 않게 한다
    const texel = (this.range * 2) / this.sun.shadow.mapSize.x;
    for (const axis of [this.right, this.up]) {
      const d = t.dot(axis);
      t.addScaledVector(axis, Math.round(d / texel) * texel - d);
    }
    this.sun.position.copy(t).addScaledVector(SUN_DIR, 400);
    const box = { target: t, right: this.right, up: this.up, range: this.sun.castShadow ? this.range : 0 };
    this.chunks.scatter.update(camera, carX - lx, carZ - lz, box);
    this.structures.update(camera, carX - lx, carZ - lz, box);
  }
}
