import * as THREE from 'three';
import { FixedStep } from './core/fixedStep';
import { Input } from './core/input';
import { DEG } from './core/math';
import { RenderOrigin } from './core/origin';
import { TireFx } from './fx/tireFx';
import { DebugPanel, loadTuning } from './ui/debugPanel';
import { CarVisual, createPlaceholderCar } from './vehicle/carModel';
import { ChaseCamera } from './vehicle/chaseCamera';
import { createCar, interpolateCar, stepCar, type CarInput } from './vehicle/physics';
import { FlatWorld } from './world/flatWorld';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

function start(): void {
  const renderer = new THREE.WebGLRenderer({ canvas: $<HTMLCanvasElement>('#view'), antialias: true, powerPreference: 'high-performance' });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.85;
  renderer.shadowMap.enabled = true;

  const tuning = loadTuning();
  const panel = new DebugPanel(tuning);
  const input = new Input();
  const clock = new FixedStep();
  const origin = new RenderOrigin();
  const world = new FlatWorld(renderer);
  const visual = new CarVisual(createPlaceholderCar());
  const chase = new ChaseCamera();
  const tires = new TireFx();
  world.scene.add(visual.root, tires.group);

  // 물리 상태 둘(직전, 현재)과 그 사이를 이은 화면용 하나
  let car = createCar(-2.8, 0, 0);
  let before = { ...car };
  const shown = { ...car };

  const resize = () => {
    const w = innerWidth;
    const h = Math.max(1, innerHeight);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(w, h, false);
    chase.resize(w, h);
  };
  addEventListener('resize', resize);
  resize();

  input.onReset = () => {
    const p = world.recover(car.z, car.heading);
    car = createCar(p.x, p.z, p.heading);
    before = { ...car };
    chase.snap(car);
    tires.breakTrail();
  };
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
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    const keys: CarInput = input.read();
    const alpha = clock.advance(dt, (step) => {
      Object.assign(before, car);
      stepCar(car, keys, tuning, step);
    });
    interpolateCar(shown, before, car, alpha);

    origin.update(shown.x, shown.z, (dx, dz) => tires.shift(dx, dz));
    const px = shown.x - origin.x;
    const pz = shown.z - origin.z;
    visual.root.position.set(px, 0, pz);
    visual.update(shown, keys.brake > 0 || keys.handbrake, tuning, dt);
    chase.update(shown, px, pz, tuning, dt);
    tires.setViewport(renderer.domElement.height, chase.camera.fov);
    tires.update(shown, px, pz, keys.handbrake, dt);
    world.update(shown.x, shown.z, origin.x, origin.z, chase.camera);
    renderer.render(world.scene, chase.camera);

    const speed = Math.hypot(shown.vx, shown.vz);
    speedText.textContent = String(Math.round(speed * 3.6));
    driven += speed * dt;
    if (driven > 500) help.classList.add('off');
    if (dt > 0) fps += (1 / dt - fps) * 0.05;
    if ((statTimer += dt) > 0.25) {
      statTimer = 0;
      panel.stats.fps = Math.round(fps);
      panel.stats.slip = Math.round(shown.slip / DEG);
    }
  };
  renderer.setAnimationLoop(frame);

  if (import.meta.env.DEV) {
    // 자동 확인용. 배포판에는 들어가지 않는다
    Object.assign(window, { __drive: { get car() { return car; }, set: (v: object) => { Object.assign(car, v); before = { ...car }; }, renderer, origin } });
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
