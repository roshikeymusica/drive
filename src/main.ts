import * as THREE from 'three';
import { Sound } from './audio/sound';
import { defaultTuning } from './config/tuning';
import { FixedStep } from './core/fixedStep';
import { Input } from './core/input';
import { TouchControls } from './ui/touch';
import { DEG, clamp, smoothstep } from './core/math';
import { RenderOrigin } from './core/origin';
import { seedFromText } from './core/random';
import { Burst } from './fx/burst';
import { BoostFx } from './fx/boostFx';
import { Rain } from './fx/rain';
import { TireFx } from './fx/tireFx';
import { AiMatch } from './modes/aiMatch';
import { CustomMatch } from './modes/customMatch';
import { DuelMatch } from './modes/duelMatch';
import { FriendMatch } from './modes/friendMatch';
import { Match, MatchUi, type Handlers } from './modes/match';
import { Records } from './modes/records';
import { TimeMatch } from './modes/timeMatch';
import type { Rival } from './modes/field';
import { Free } from './modes/free';
import { IDLE, type Frame, type ModeId, type Play } from './modes/modes';
import { readRoute } from './modes/route';
import { Title } from './modes/title';
import { ModelLoader } from './render/modelLoader';
import { Pipeline } from './render/pipeline';
import { AutoResolution, guessQuality } from './render/quality';
import { DebugPanel, loadTuning } from './ui/debugPanel';
import { Menu } from './ui/menu';
import { SeedBar, randomSeed } from './ui/seedBar';
import { effectiveQuality, loadSettings } from './ui/settings';
import { CarVisual, createPlaceholderCar } from './vehicle/carModel';
import { Fleet } from './vehicle/fleet';
import { ChaseCamera } from './vehicle/chaseCamera';
import { collide, type Hit } from './vehicle/collision';
import { createCar, interpolateCar, sinkCar, stepCar } from './vehicle/physics';
import { indoor } from './world/atmosphere';
import { CoastWorld } from './world/coastWorld';
import { Course, goalZ, type Pose } from './world/gen/course';
import { Road } from './world/gen/road';
import { isTree } from './world/gen/plants';
import { Obstacles } from './world/obstacles';
import { WorldGround } from './world/worldGround';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

// 물에 빠졌을 때: 어두워지기 시작, 완전히 어두워져 길로 옮김, 다시 밝아짐 (초)
const SINK_FADE = 0.3;
const SINK_MOVE = 1;
const SINK_END = 1.6;

function start(): void {
  const renderer = new THREE.WebGLRenderer({ canvas: $<HTMLCanvasElement>('#view'), antialias: false, powerPreference: 'high-performance' });
  renderer.shadowMap.enabled = true;

  const tuning = loadTuning();
  const stock = defaultTuning();
  /** 지금 쓰는 조작감. 레이스에서는 모두 같은 조건이 되게 기본값으로 고정한다 */
  const feel = () => (play.match ? stock : tuning);
  const settings = loadSettings(() => guessQuality(renderer.getContext(), matchMedia('(hover: none) and (pointer: coarse)').matches));
  const panel = new DebugPanel(tuning);
  const input = new Input(new TouchControls());
  const clock = new FixedStep();
  const origin = new RenderOrigin();
  const route = readRoute(location.search);
  const firstSeed = (route.screen === 'play' && route.seed) || randomSeed();
  const world = new CoastWorld(renderer, seedFromText(firstSeed));
  let ground = new WorldGround(seedFromText(firstSeed));
  let obstacles = new Obstacles(ground.terrain, world.broken);
  const visual = new CarVisual(createPlaceholderCar());
  // 진짜 모델이 도착할 때까지 로딩 화면을 유지한다. 너무 오래 걸리면 임시 모델로 먼저 시작한다
  const models = new ModelLoader(renderer);
  let modelsReady = false;
  const modelWait = setTimeout(() => { modelsReady = true; }, 15000);
  void Promise.all([
    Promise.all([models.load('car'), models.load('rivals')]).then(([car, rivals]) => {
      if (!car || !visual.replace(car) || !rivals) return;
      try {
        fleet.use(rivals, car);
      } catch (e) {
        console.warn(e);
      }
    }),
    models.load('nature').then((m) => m && world.useNature(m)),
    models.load('roadside').then((m) => m && world.useRoadside(m)),
  ]).then(() => {
    clearTimeout(modelWait);
    modelsReady = true;
    // 첫 구조물까지는 한참 달려야 하니, 시작하고 나서 받는다
    void models.load('structures').then((m) => m && world.useStructures(m));
  });
  const chase = new ChaseCamera();
  const tires = new TireFx();
  const burst = new Burst();
  const boostFx = new BoostFx();
  const rain = new Rain();
  const fleet = new Fleet();
  world.scene.add(visual.root, tires.group, burst.points, boostFx.group, fleet.group, rain.lines);

  // 물리 상태 둘(직전, 현재)과 그 사이를 이은 화면용 하나
  let car = createCar();
  let before = { ...car };
  const shown = { ...car };
  /** 상대 차가 화면의 중심일 때 쓰는 그 차의 모습 */
  const other = { ...car };
  /** 물에 빠진 뒤 지난 시간. 평소에는 null */
  let sinking: number | null = null;

  // ---- 화면 크기와 그래픽 옵션
  const auto = new AutoResolution();
  const pipeline = new Pipeline(renderer, effectiveQuality(settings));
  const resize = () => {
    const quality = effectiveQuality(settings);
    const w = innerWidth;
    const h = Math.max(1, innerHeight);
    renderer.setPixelRatio(Math.min(devicePixelRatio, quality.maxPixelRatio));
    renderer.setSize(w, h, false);
    chase.resize(w, h);
    pipeline.resize(quality, auto.scale);
  };
  const applyGraphics = () => {
    auto.reset();
    world.setQuality(effectiveQuality(settings));
    rain.setAmount(effectiveQuality(settings).rain);
    resize();
  };
  addEventListener('resize', resize);
  applyGraphics();

  // ---- 소리: 브라우저는 키나 마우스를 한 번 눌러야 소리를 허락한다
  let audio: AudioContext | null = null;
  let sound: Sound | null = null;
  let noAudio = false;
  const soundHint = $('#sound-hint');
  const wakeAudio = () => {
    if (noAudio) return;
    if (!audio) {
      try {
        audio = new AudioContext();
        audio.addEventListener('statechange', () => { if (audio!.state === 'running') soundHint.hidden = true; });
        sound = new Sound(audio);
        sound.setVolumes({ master: 0, engine: settings.engine, ambience: settings.ambience });
      } catch (e) {
        console.warn('소리를 켤 수 없음', e);
        noAudio = true;
        return;
      }
    }
    if (audio.state === 'suspended' && !document.hidden) void audio.resume();
  };
  addEventListener('keydown', wakeAudio);
  addEventListener('pointerdown', wakeAudio);
  addEventListener('pointerup', wakeAudio); // 휴대폰은 손을 뗄 때 허락한다
  // 게임패드 버튼으로는 소리를 허락하지 않는 브라우저가 있다. 잠시 기다려 보고 안 켜졌으면 방법을 알려 준다
  input.onPadPress = () => {
    play.skip?.();
    wakeAudio();
    if (audio?.state !== 'running') setTimeout(() => { if (audio && audio.state !== 'running' && !document.hidden) soundHint.hidden = false; }, 700);
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void audio?.suspend();
    else void audio?.resume();
  });

  // ---- 차를 길 위에 놓기
  /** boost 는 이어서 쓸 부스트 시간 */
  const place = (p: Pose, boost = 0) => {
    car = { ...createCar(p.x, p.z, p.heading), y: ground.height(p.x, p.z), boost };
    before = { ...car };
    chase.snap(car);
    pipeline.cut();
    tires.breakTrail();
    boostFx.breakTrail();
  };
  const putOnRoad = (x: number, z: number, heading: number) => place(ground.recover(x, z, heading));
  const recover = () => {
    if (sinking !== null || waiting) return;
    if (!play.respawn) return putOnRoad(car.x, car.z, car.heading);
    const p = play.respawn();
    if (p) place(p, car.boost);
  };

  // ---- 메뉴
  const togglePanel = () => { if (!play.match) panel.toggle(); };
  const menu = new Menu(settings, {
    onGraphics: applyGraphics,
    onSound: () => {},
    onRecover: recover,
    onTuning: togglePanel,
    onGiveUp: () => { if (play instanceof Match) play.giveUp(); },
    onMain: () => goTitle(),
    isLive: () => !!play.live,
  });
  input.onReset = recover;
  input.onTogglePanel = togglePanel;
  input.onMenu = (pad) => {
    if (!play.drive) return false;
    menu.toggle(pad);
    return true;
  };
  input.onPick = (step) => {
    if (menu.isOpen) {
      menu.pick(step);
      return true;
    }
    if (play.drive || !play.pick) return false;
    if (step !== 'back') play.pick(step);
    return true;
  };
  $('#view').addEventListener('pointerdown', () => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.focus();
  });
  const focusHint = $('#focus');
  const showFocus = () => { focusHint.hidden = document.hasFocus(); };
  addEventListener('keydown', (e) => { if (!e.repeat) play.skip?.(); });
  addEventListener('pointerdown', () => play.skip?.());
  addEventListener('focus', showFocus);
  addEventListener('blur', showFocus);
  showFocus();

  // ---- 시드가 바뀌면 새 길의 출발점에서 다시 시작한다
  const loading = $('#loading');
  const loadingText = $('#loading b');
  const fade = $('#fade');
  let waiting = true;
  const seedBar = new SeedBar((text) => {
    const seed = seedFromText(text);
    const finish = play.finishAt !== undefined ? play.finishAt : play.distance ? goalZ(new Road(seed, true), play.distance) : null;
    world.setSeed(seed, play.match, finish);
    ground = new WorldGround(seed, play.match, finish);
    obstacles = new Obstacles(ground.terrain, world.broken);
    sinking = null;
    fade.style.opacity = '0';
    const start = play.mapped?.(new Course(ground.terrain.road), text, ground);
    if (start) place(start);
    else putOnRoad(ground.terrain.road.xAt(30), 30, 0);
    waiting = true;
    loading.classList.remove('off');
    menu.close();
  });

  // ---- 메인 화면과 모드. 둘 다 아래의 같은 루프로 돌아간다
  const title = new Title((mode) => {
    startMode(mode);
    seedBar.showAddress(mode);
  });
  const matchUi = new MatchUi();
  const forMatch: Handlers = {
    onMap: (fresh) => (fresh ? seedBar.set(randomSeed()) : seedBar.again()),
    onMain: () => goTitle(),
    onHost: () => seedBar.showAddress('custom', null),
    onSeed: (seed) => seedBar.set(seed),
    onFriend: () => playFriend(null, () => seedBar.again()),
    onAi: () => {
      startMode('duel');
      seedBar.showAddress('duel', null);
    },
    onGoal: (goal) => forMatch.onFinish(goal === null ? null : goalZ(ground.terrain.road, goal)),
    onFinish: (z) => {
      ground = new WorldGround(ground.terrain.road.seed, true, z);
      obstacles = new Obstacles(ground.terrain, world.broken);
      world.setFinish(ground.terrain);
      return { course: new Course(ground.terrain.road), ground };
    },
    onPlace: (pose) => place(pose),
    onSound: (shot) => sound?.play(shot, 1),
    onCrash: (speed) => {
      if (play.focus) return; // 화면 밖에서 부딪혔다
      const k = clamp(speed / 25, 0.1, 1);
      chase.kick(k * 0.8);
      if (crashTimer > 0) return; // 비비는 동안 소리가 겹치지 않게
      crashTimer = 0.18;
      sound?.play('thud', k);
      burst.emit('spark', 6 + k * 22, [car.x - origin.x, car.y + 0.6, car.z - origin.z], [1, 0.25], [car.vx * 0.6, 1.5, car.vz * 0.6], 4);
    },
  };
  const custom = new CustomMatch(matchUi, forMatch);
  const modes: Partial<Record<ModeId, Play>> = {
    free: new Free(),
    time: new TimeMatch(matchUi, forMatch, new Records()),
    ai: new AiMatch(matchUi, forMatch),
    duel: new DuelMatch(matchUi, forMatch),
    custom,
  };
  const friend = new FriendMatch(matchUi, forMatch);
  let play: Play = title;
  /** map 은 맵을 새로 까는 일. 없으면 지금 맵에서 이어 간다 */
  const enter = (next: Play, map?: () => void) => {
    play.leave();
    play = next;
    document.body.toggleAttribute('data-match', play.match);
    map?.();
    play.enter();
  };
  const startMode = (mode: ModeId) => {
    const next = modes[mode]!;
    // 레이스 맵은 가드레일이 달라서 다시 깔아야 한다
    enter(next, next.match ? () => seedBar.again() : undefined);
  };
  /** room 이 있으면 그 방에 참가하고, 없으면 방을 만드는 화면으로 간다 */
  const playFriend = (room: string | null, map: () => void) => {
    friend.invite(room);
    enter(friend, map);
    seedBar.showAddress('duel', room);
  };
  /** 링크로 Custom Match 의 방에 들어간다 */
  const joinCustom = (room: string, map: () => void) => {
    custom.invite(room);
    enter(custom, map);
    seedBar.showAddress('custom', room);
  };
  /** 메인으로 돌아갈 때마다 새 맵을 깔아 둔다. Free 를 누르면 그 맵에서 바로 달린다 */
  const goTitle = () => {
    panel.hide();
    seedBar.showAddress(null);
    enter(title, () => seedBar.set(randomSeed()));
  };
  if (route.screen === 'play' && route.room) (route.mode === 'custom' ? joinCustom : playFriend)(route.room, () => seedBar.set(firstSeed));
  else if (route.screen === 'play') {
    enter(modes[route.mode]!, () => seedBar.set(firstSeed));
    seedBar.showAddress(route.mode);
  } else {
    enter(title, () => seedBar.set(firstSeed));
    seedBar.showAddress(null);
    if (route.soon) title.soon(route.soon);
  }

  const floor = (x: number, z: number) => ground.height(x + origin.x, z + origin.z, car.y);
  /** 카메라는 터널 벽을 뚫고 나가지 않는다 */
  const confine = (x: number, z: number) => {
    const p = ground.confine(x + origin.x, z + origin.z, car.y);
    return { x: p.x - origin.x, z: p.z - origin.z };
  };

  /** 부딪힌 결과를 화면과 소리로 보여 준다 */
  const react = ({ obstacle: o, kind, speed }: Hit) => {
    const at: [number, number, number] = [o.item.x - origin.x, o.item.y, o.item.z - origin.z];
    const k = clamp(speed / 40, 0.15, 1);
    chase.kick(kind === 'break' ? k * 0.7 : k);
    if (kind === 'bump') {
      sound?.play('thud', k);
      burst.emit('dust', 10 + k * 20, [at[0], at[1] + 0.6, at[2]], [0.6, 0.4], [car.vx * 0.2, 1.5, car.vz * 0.2], 2);
      return;
    }
    world.broken.add(o.cx, o.cz, o.code);
    world.chunks.hide(o.cx, o.cz, o.code);
    world.wreckage.add(o.item, car.vx, car.vz, (x, z) => ground.height(x, z, car.y));
    if (!isTree(o.item.kind)) {
      sound?.play('thud', k * 0.6);
      burst.emit(o.item.kind === 'marker' ? 'dust' : 'spark', 12 + k * 20, [at[0], at[1] + 0.5, at[2]], [0.15, 0.3], [car.vx * 0.4, 2, car.vz * 0.4], 3);
      return;
    }
    sound?.play('crack', k);
    const push: [number, number, number] = [car.vx * 0.45, 3, car.vz * 0.45];
    burst.emit('wood', 30 + k * 30, [at[0], at[1] + 0.8, at[2]], [0.3, 0.5], push, 4);
    const crown = o.item.kind.startsWith('pine') ? 6.5 : 4;
    burst.emit('leaf', 50 + k * 60, [at[0], at[1] + crown * o.item.sy, at[2]], [1.8 * o.item.sx, 1.6], [car.vx * 0.2, 1, car.vz * 0.2], 3);
  };

  const splash = () => {
    sinking = 0;
    const speed = Math.hypot(car.vx, car.vz, car.vy);
    const k = clamp(speed / 35, 0.3, 1);
    sound?.play('splash', k);
    chase.kick(k * 0.6);
    const at: [number, number, number] = [car.x - origin.x, 0.2, car.z - origin.z];
    burst.emit('water', 260 + k * 240, at, [1.6, 0.2], [car.vx * 0.25, 4 + k * 5, car.vz * 0.25], 3.5 + k * 3);
  };

  // 파도 소리: 바다까지의 거리를 가끔만 다시 잰다
  let sea = 0;
  const listenSea = (at: { x: number; y: number; z: number }) => {
    let shore = 320;
    for (let d = 15; d < 320; d += 20) {
      if (ground.terrain.natural(at.x - d, at.z) < 0.5) { shore = d; break; }
    }
    sea = Math.exp(-shore / 130) * Math.exp(-Math.max(at.y, 0) / 45);
  };

  const speedText = $('#speed b');
  let fps = 60;
  let statTimer = 1;
  let sparkTimer = 0;
  let crashTimer = 0;
  let staged = 0;
  let followed: Rival | null = null;
  let last = performance.now();

  const frame = (now: number) => {
    const raw = (now - last) / 1000;
    const real = Math.min(raw, 0.1);
    last = now;
    if (menu.isOpen && !play.drive) menu.close(); // 메뉴를 보는 사이에 친구가 먼저 들어왔다
    const opened = menu.isOpen;
    const paused = opened && !play.live;
    input.enabled = play.drive && !opened;
    // 느린 화면은 흐르는 시간만 줄인다. 물리 계산의 간격은 그대로다
    const rate = play.rate ?? 1;
    const dt = paused ? 0 : real * rate;
    const pressed = input.read(); // 멈춰 있어도 게임패드 Start 는 읽어야 한다
    const keys = play.control(!play.drive || waiting || opened || sinking !== null ? IDLE : pressed, car);
    const tune = feel();

    const alpha = clock.advance(dt, (step) => {
      Object.assign(before, car);
      if (sinking !== null) {
        sinkCar(car, step, Math.max(ground.height(car.x, car.z), -6));
        return;
      }
      stepCar(car, keys, tune, step, ground);
      collide(car, obstacles.near(car.x, car.z), tune).forEach(react);
      if (!waiting) play.step?.(step, car, keys);
      if (car.y < -0.35) splash();
    });
    if (sinking !== null) {
      const was = sinking;
      sinking += dt;
      if (was < SINK_MOVE && sinking >= SINK_MOVE) place(play.respawn?.() ?? ground.recover(car.x, car.z, car.heading), car.boost);
      if (sinking >= SINK_END) sinking = null;
      const s = sinking ?? SINK_END;
      fade.style.opacity = String(s < SINK_MOVE ? smoothstep(SINK_FADE, SINK_MOVE - 0.05, s) : 1 - smoothstep(SINK_MOVE + 0.1, SINK_END, s));
    }
    interpolateCar(shown, before, car, alpha);
    // 카메라, 땅, 그림자, 바다, 소리는 모두 이 차를 따라간다
    const focus = play.focus ?? null;
    if (focus) interpolateCar(other, focus.before, focus.car, alpha);
    const center = focus ? other : shown;

    origin.update(center.x, center.z, (dx, dz) => {
      tires.shift(dx, dz);
      burst.shift(dx, dz);
      boostFx.shift(dx, dz);
      fleet.shift(dx, dz);
      world.setOrigin(origin.x, origin.z);
      pipeline.shift(dx, dz);
    });
    const px = shown.x - origin.x;
    const pz = shown.z - origin.z;
    visual.root.position.set(px, shown.y, pz);
    visual.update(shown, keys.brake > 0 || keys.handbrake, tune, dt);
    const speed = Math.hypot(center.vx, center.vz);
    const cx = center.x - origin.x;
    const cz = center.z - origin.z;
    const view: Frame = { x: center.x, z: center.z, px: cx, y: center.y, pz: cz, speed, dt, real: paused ? 0 : real, now, behind: alpha * clock.dt };
    play.update(view);
    const shot = play.shoot?.(chase.camera, view) ?? 0;
    if (shot !== staged || focus !== followed) {
      // 카메라가 바뀌는 순간이라 이전 장면과 섞이지 않게 한다
      staged = shot;
      followed = focus;
      chase.snap(center);
      pipeline.cut();
    }
    if (!shot) chase.update(center, cx, cz, tune, dt, (x, z) => Math.max(floor(x, z), 0), settings.shake, confine);
    visual.body.updateWorldMatrix(true, false);
    boostFx.update(shown.boost > 0, visual.body.matrixWorld, chase.camera, dt);
    fleet.update(play.rivals ?? [], alpha, origin, chase.camera, tune, dt);
    crashTimer -= dt;
    const room = ground.indoors(center.x, center.z, center.y);
    indoor.uIndoor.value.set((room?.x ?? 0) - origin.x, room?.y ?? 0, (room?.z ?? 0) - origin.z, room?.dark ?? 0);
    for (const fx of [tires, burst]) fx.setViewport(renderer.domElement.height * auto.scale, chase.camera.fov);
    tires.update(shown, px, pz, keys.handbrake, dt, floor);
    if (shown.scrape > 0.1 && (sparkTimer += dt * 90 * shown.scrape) > 1) {
      const sx = Math.cos(shown.heading) * 1;
      const sz = -Math.sin(shown.heading) * 1;
      burst.emit('spark', Math.floor(sparkTimer), [px - sx, shown.y + 0.55, pz - sz], [0.5, 0.2], [shown.vx * 0.6, 1, shown.vz * 0.6], 3);
      sparkTimer %= 1;
    }
    burst.update(dt);
    if (world.lines.update([car, ...(play.rivals ?? []).map((r) => r.car)], dt)) sound?.play('thud', 0.2);
    rain.update(world.raining, room?.dark ?? 0, center, dt);
    world.wreckage.update(dt, (x, z) => ground.height(x, z, car.y));
    world.update(center.x, center.z, cx, center.y, cz, chase.camera, real, play.ahead);
    if (waiting) {
      const p = world.chunks.progress(shown.x, shown.z, 700);
      loadingText.textContent = `${Math.round(p * (modelsReady ? 100 : 99))}%`;
      if (p === 1 && modelsReady) {
        waiting = false;
        loading.classList.add('off');
        play.ready?.();
      }
    }
    const cars = [visual.root.matrixWorld, ...fleet.close];
    world.lights.update(chase.camera, origin.x, origin.z, cars);
    pipeline.render(world.scene, chase.camera, cars, view.real, tune.motionBlur);
    if (!waiting && !paused && auto.tick(raw)) pipeline.resize(effectiveQuality(settings), auto.scale);

    if (sound) {
      const quiet = paused || waiting;
      sound.setVolumes({ master: quiet ? 0 : settings.volume, engine: play.engine ? settings.engine : 0, ambience: settings.ambience });
      const look = chase.camera.matrixWorld.elements;
      sound.update({
        speed, topSpeed: tune.topSpeed, throttle: focus ? (focus.braking ? 0 : 0.8) : keys.throttle,
        slide: clamp((Math.abs(center.slip) - 0.08) / 0.55, 0, 1) * clamp((speed - 3) / 8, 0, 1),
        paved: center.paved, grounded: center.grounded, scrape: center.scrape, boost: center.boost > 0 ? 1 : 0, rate,
        sea, rain: world.raining ? 1 - 0.85 * (room?.dark ?? 0) : 0, seaPan: -look[0]!, // 바다는 -X 쪽. 카메라 오른쪽 방향과 비교한다
        underwater: sinking !== null && sinking < SINK_MOVE,
      }, dt);
    }

    speedText.textContent = String(Math.round(speed * 3.6));
    if (real > 0) fps += (1 / real - fps) * 0.05;
    if ((statTimer += real) > 0.25) {
      statTimer = 0;
      listenSea(center);
      Object.assign(panel.stats, {
        fps: Math.round(fps), slip: Math.round(shown.slip / DEG), chunks: world.chunks.stats.loaded,
        size: pipeline.size, km: Math.round(shown.z / 100) / 10,
      });
    }
  };
  renderer.setAnimationLoop(frame);

  if (import.meta.env.DEV) {
    // 자동 확인용. 배포판에는 들어가지 않는다
    Object.assign(window, {
      __drive: {
        renderer, origin, world, pipeline, fleet, chase, visual, auto, settings, applyGraphics, putOnRoad, Sound,
        get car() { return car; },
        get play() { return play; },
        set: (v: object) => { Object.assign(car, v); before = { ...car }; },
        get ground() { return ground; },
        get obstacles() { return obstacles; },
        get waiting() { return waiting; },
        get sinking() { return sinking; },
        get audio() { return audio; },
      },
    });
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
