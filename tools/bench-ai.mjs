// AI 11대를 화면 없이 완주시켜 기록, 부스트, 복귀를 잰다. 맵이나 AI 를 고치기 전과 후를 견줄 때 쓴다.
// 실행: npm run bench                          시드 24개 × 난이도 3개
//       npm run bench -- --seeds 48            시드 수
//       npm run bench -- --goal 50000          결승점까지의 거리 (Custom Match 의 긴 코스)
//       npm run bench -- --save 이름           tools/bench/이름.json 에 저장
//       npm run bench -- --against 이름        저장해 둔 값과 나란히 보여 준다
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { createServer } from 'vite';

const LEVELS = ['easy', 'normal', 'hard'];
const DT = 1 / 120;
const LIMIT = 420; // 기본 코스에서 이 시간(초) 안에 못 들어오면 완주하지 못한 것으로 친다. 긴 코스는 그만큼 더 준다

/** 게임 코드는 타입스크립트라서 vite 로 읽어 온다 */
async function load() {
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)), configFile: false, logLevel: 'error', appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
  });
  const get = (path) => vite.ssrLoadModule(`/src/${path}.ts`);
  const all = Object.assign({}, ...await Promise.all([
    'config/tuning', 'config/race', 'core/random', 'modes/field', 'modes/race', 'vehicle/physics', 'world/gen/course', 'world/worldGround',
  ].map(get)));
  // 맵 성격이 없던 때의 코드도 잴 수 있게 한다
  const style = existsSync(new URL('../src/world/gen/mapStyle.ts', import.meta.url)) ? await get('world/gen/mapStyle') : null;
  return { vite, game: { ...all, styleOf: (seed) => style?.mapStyle(seed).name ?? '-' } };
}

/** 한 판. 내 차는 아주 먼 곳에 세워 둔다 */
function run(game, name, level, goal) {
  const seed = game.seedFromText(name);
  let ground = new game.WorldGround(seed, true);
  if (goal) ground = new game.WorldGround(seed, true, game.goalZ(ground.terrain.road, goal));
  const limit = LIMIT * Math.max(1, (goal ?? 0) / 10000);
  const race = new game.Race(new game.Course(ground.terrain.road));
  const field = new game.Field(race, ground, game.defaultTuning(), seed, level);
  const me = { ...game.createCar(9999, -9999, 0), y: -999 };
  const start = { ...me, ...race.slot };
  const { rivals, track } = field;
  let boosts = 0;
  let rescues = 0;
  let scrape = 0;
  let air = 0;
  const was = rivals.map(() => ({ boost: 0, stall: 0 }));
  race.begin(race.slot);
  while (race.time < limit && rivals.some((r) => r.racer.finish === null)) {
    if (race.phase === 'countdown') race.step(DT, start, { throttle: 0, brake: 0, steer: 0, handbrake: false });
    else race.time += DT;
    field.step(DT, me);
    rivals.forEach(({ car, racer }, i) => {
      if (racer.finish === null) {
        if (car.boost > was[i].boost) boosts++;
        if (racer.stall > was[i].stall) rescues++;
        if (car.scrape > 0) scrape += DT;
        if (!car.grounded) air += DT;
      }
      was[i] = { boost: car.boost, stall: racer.stall };
    });
  }
  const times = rivals.map((r) => r.racer.finish).filter((t) => t !== null).sort((a, b) => a - b);
  // 급커브는 출발선과 결승선 사이만 센다
  const { length } = race.course;
  const sharp = track.corners.reduce((n, c) => n + Math.max(0, Math.min(c.to, length) - Math.max(c.from, 0)), 0);
  return {
    seed: name, level, style: game.styleOf(seed), length, sharp,
    missing: rivals.length - times.length, rescues, boosts: boosts / rivals.length, scrape: scrape / rivals.length, air: air / rivals.length,
    pads: rivals.reduce((n, r) => n + (r.racer.taken?.size ?? 0), 0) / rivals.length,
    first: times[0] ?? limit, mean: times.reduce((a, b) => a + b, 0) / (times.length || 1), last: times.at(-1) ?? limit,
  };
}

const mean = (rows, key) => rows.reduce((n, r) => n + r[key], 0) / rows.length;

/** 여러 판을 한 줄로 */
function line(label, rows) {
  const f = (key, digits = 1) => mean(rows, key).toFixed(digits);
  return {
    '': label, 판: rows.length, '1등': f('first'), 평균: f('mean'), 꼴찌: f('last'), 부스트: f('boosts', 2), 발판: rows[0].pads === undefined ? '-' : f('pads', 2), '긁은 시간': f('scrape', 2), '뜬 시간': f('air', 2),
    복귀: rows.reduce((n, r) => n + r.rescues, 0), '못 들어옴': rows.reduce((n, r) => n + r.missing, 0), '급커브(m)': f('sharp', 0), '코스(m)': f('length', 0),
  };
}

function report(title, rows) {
  console.log(`\n${title}`);
  console.table(LEVELS.map((level) => line(level, rows.filter((r) => r.level === level))));
  const styles = [...new Set(rows.map((r) => r.style))].sort();
  if (styles.length < 2) return;
  console.table(styles.flatMap((style) => LEVELS.map((level) => line(`${style} ${level}`, rows.filter((r) => r.style === style && r.level === level)))));
}

if (isMainThread) {
  const args = process.argv.slice(2);
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const file = (name) => new URL(`./bench/${name}.json`, import.meta.url);
  const count = Number(option('--seeds') ?? 24);
  const goal = option('--goal') ? Number(option('--goal')) : undefined;
  const jobs = Array.from({ length: count }, (_, i) => LEVELS.map((level) => ({ name: `bench-${i + 1}`, level, goal }))).flat();
  const rows = [];
  await Promise.all(Array.from({ length: Math.min(availableParallelism(), jobs.length) }, () => new Promise((done, fail) => {
    const worker = new Worker(new URL(import.meta.url));
    worker.on('error', fail);
    worker.on('message', (row) => {
      if (row) rows.push(row);
      const job = jobs.shift();
      if (job) worker.postMessage(job);
      else { worker.postMessage(null); done(); }
    });
  })));
  const order = (r) => Number(r.seed.split('-')[1]) * 10 + LEVELS.indexOf(r.level);
  rows.sort((a, b) => order(a) - order(b));
  const against = option('--against');
  if (against) report(`저장해 둔 값: ${against}`, JSON.parse(await readFile(file(against), 'utf8')));
  report('지금', rows);
  const save = option('--save');
  if (save) {
    await mkdir(new URL('./bench/', import.meta.url), { recursive: true });
    await writeFile(file(save), `[\n${rows.map((r) => JSON.stringify(r, (_, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v))).join(',\n')}\n]\n`);
  }
} else {
  const { vite, game } = await load();
  parentPort.on('message', (job) => {
    if (job) return parentPort.postMessage(run(game, job.name, job.level, job.goal));
    parentPort.close();
    void vite.close();
  });
  parentPort.postMessage(null);
}
