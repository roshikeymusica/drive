import * as THREE from 'three';
import { FixedStep } from './core/fixedStep';
import { Input } from './core/input';
import { DEG } from './core/math';
import { RenderOrigin } from './core/origin';
import { TireFx } from './fx/tireFx';
import { Pipeline } from './render/pipeline';
import { AutoResolution, QUALITY, initialQuality, saveQuality, type QualityName } from './render/quality';
import { DebugPanel, loadTuning } from './ui/debugPanel';
import { CarVisual, createPlaceholderCar } from './vehicle/carModel';
import { ChaseCamera } from './vehicle/chaseCamera';
import { createCar, interpolateCar, stepCar, type CarInput } from './vehicle/physics';
import { SeedBar, randomSeed, seedFromUrl } from './ui/seedBar';
import { seedFromText } from './core/random';
import { CoastWorld } from './world/coastWorld';
import { WorldGround } from './world/worldGround';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

function start(): void {
  const renderer = new THREE.WebGLRenderer({ canvas: $<HTMLCanvasElement>('#view'), antialias: false, powerPreference: 'high-performance' });
  renderer.shadowMap.enabled = true;

  const tuning = loadTuning();
  const panel = new DebugPanel(tuning);
  const input = new Input();
  const clock = new FixedStep();
  const origin = new RenderOrigin();
  const firstSeed = seedFromUrl() ?? randomSeed();
  const world = new CoastWorld(renderer, seedFromText(firstSeed));
  let ground = new WorldGround(seedFromText(firstSeed));
  const visual = new CarVisual(createPlaceholderCar());
  const chase = new ChaseCamera();
  const tires = new TireFx();
  world.scene.add(visual.root, tires.group);

  // 물리 상태 둘(직전, 현재)과 그 사이를 이은 화면용 하나
  let car = createCar();
  let before = { ...car };
  const shown = { ...car };

  let qualityName = initialQuality(renderer.getContext());
  const auto = new AutoResolution();
  const pipeline = new Pipeline(renderer, QUALITY[qualityName]);
  const resize = () => {
    const quality = QUALITY[qualityName];
    const w = innerWidth;
    const h = Math.max(1, innerHeight);
    renderer.setPixelRatio(Math.min(devicePixelRatio, quality.maxPixelRatio));
    renderer.setSize(w, h, false);
    chase.resize(w, h);
    pipeline.resize(quality, auto.scale);
  };
  const setQuality = (name: QualityName) => {
    qualityName = name;
    auto.reset();
    world.setQuality(QUALITY[name]);
    resize();
  };
  const qualitySelect = $<HTMLSelectElement>('#quality select');
  qualitySelect.replaceChildren(...Object.entries(QUALITY).map(([value, q]) => new Option(q.label, value)));
  qualitySelect.value = qualityName;
  qualitySelect.addEventListener('change', () => {
    setQuality(qualitySelect.value as QualityName);
    saveQuality(qualityName);
    qualitySelect.blur();
  });
  addEventListener('resize', resize);
  setQuality(qualityName);

  /** 그 근처 도로 위에 차를 세운다 */
  const putOnRoad = (x: number, z: number, heading: number) => {
    const p = ground.recover(x, z, heading);
    car = { ...createCar(p.x, p.z, p.heading), y: p.y };
    before = { ...car };
    chase.snap(car);
    pipeline.cut();
    tires.breakTrail();
  };
  input.onReset = () => putOnRoad(car.x, car.z, car.heading);

  // 시드가 바뀌면 새 길의 출발점에서 다시 시작한다
  const loading = $('#loading');
  const loadingText = $('#loading b');
  let waiting = true;
  const seedBar = new SeedBar((text) => {
    const seed = seedFromText(text);
    world.setSeed(seed);
    ground = new WorldGround(seed);
    putOnRoad(ground.terrain.road.xAt(30), 30, 0);
    waiting = true;
    loading.classList.remove('off');
  });
  seedBar.set(firstSeed);
  input.onTogglePanel = () => panel.toggle();
  const tuneButton = $<HTMLButtonElement>('#tune');
  tuneButton.addEventListener('click', () => {
    panel.toggle();
    tuneButton.blur(); // Space 가 버튼을 다시 누르지 않게
  });
  $('#view').addEventListener('pointerdown', () => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.focus();
  });
  const focusHint = $('#focus');
  const showFocus = () => { focusHint.hidden = document.hasFocus(); };
  addEventListener('focus', showFocus);
  addEventListener('blur', showFocus);
  showFocus();

  const speedText = $('#speed b');
  const help = $('#help');
  let driven = 0;
  let fps = 60;
  let statTimer = 0;
  let last = performance.now();

  const frame = (now: number) => {
    const raw = (now - last) / 1000;
    const dt = Math.min(raw, 0.1);
    last = now;
    const keys: CarInput = waiting ? { throttle: 0, brake: 0, steer: 0, handbrake: false } : input.read();
    const alpha = clock.advance(dt, (step) => {
      Object.assign(before, car);
      stepCar(car, keys, tuning, step, ground);
    });
    if (car.y < -1.2) putOnRoad(car.x, car.z, car.heading); // 바다에 빠지면 길로
    interpolateCar(shown, before, car, alpha);

    origin.update(shown.x, shown.z, (dx, dz) => {
      tires.shift(dx, dz);
      world.setOrigin(origin.x, origin.z);
      pipeline.shift(dx, dz);
    });
    const floor = (x: number, z: number) => ground.height(x + origin.x, z + origin.z);
    const px = shown.x - origin.x;
    const pz = shown.z - origin.z;
    visual.root.position.set(px, shown.y, pz);
    visual.update(shown, keys.brake > 0 || keys.handbrake, tuning, dt);
    chase.update(shown, px, pz, tuning, dt, floor);
    tires.setViewport(renderer.domElement.height, chase.camera.fov);
    tires.update(shown, px, pz, keys.handbrake, dt, floor);
    world.update(shown.x, shown.z, px, shown.y, pz, chase.camera, dt);
    if (waiting) {
      const p = world.chunks.progress(shown.x, shown.z, 700);
      loadingText.textContent = `${Math.round(p * 100)}%`;
      if (p === 1) {
        waiting = false;
        loading.classList.add('off');
      }
    }
    pipeline.render(world.scene, chase.camera, visual.root, dt, tuning.motionBlur);
    if (!waiting && auto.tick(raw)) pipeline.resize(QUALITY[qualityName], auto.scale);

    const speed = Math.hypot(shown.vx, shown.vz);
    speedText.textContent = String(Math.round(speed * 3.6));
    driven += speed * dt;
    if (driven > 500) help.classList.add('off');
    if (dt > 0) fps += (1 / dt - fps) * 0.05;
    if ((statTimer += dt) > 0.25) {
      statTimer = 0;
      panel.stats.fps = Math.round(fps);
      panel.stats.chunks = world.chunks.stats.loaded;
      panel.stats.size = pipeline.size;
      panel.stats.km = Math.round(shown.z / 100) / 10;
      panel.stats.slip = Math.round(shown.slip / DEG);
    }
  };
  renderer.setAnimationLoop(frame);

  if (import.meta.env.DEV) {
    // 자동 확인용. 배포판에는 들어가지 않는다
    Object.assign(window, { __drive: { setQuality, auto, pipeline, chase, visual, get car() { return car; }, set: (v: object) => { Object.assign(car, v); before = { ...car }; }, renderer, origin, world, putOnRoad, get ground() { return ground; }, get waiting() { return waiting; } } });
  }
}

try {
  start();
} catch (e) {
  console.error(e);
  const box = $('#error');
  box.hidden = false;
  box.textContent = '3D 화면을 켜지 못했어요. 브라우저 설정에서 하드웨어 가속을 켠 뒤 새로고침해 주세요.';
}
