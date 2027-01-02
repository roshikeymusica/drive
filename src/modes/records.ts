import { MAX_SEED } from './route';

/** 길 모양이 바뀌기 전의 기록은 'drive.records' 에 그대로 남아 있다. 맵이 달라서 견줄 수 없으니 읽지도 지우지도 않는다 */
const STORE = 'drive.records.2';
const KEEP = 3;

/** 걸린 시간(초)과 달린 맵의 시드 */
export interface BestTime { time: number; seed: string }

/** 저장된 값은 누가 고쳤거나 깨졌을 수 있으니 맞는 것만 골라 쓴다 */
function clean(saved: unknown): BestTime[] {
  if (!Array.isArray(saved)) return [];
  return saved
    .filter((r): r is BestTime => typeof r?.time === 'number' && Number.isFinite(r.time) && r.time > 0
      && typeof r.seed === 'string' && r.seed.length > 0 && r.seed.length <= MAX_SEED)
    .map(({ time, seed }) => ({ time, seed }))
    .sort((a, b) => a.time - b.time)
    .slice(0, KEEP);
}

/** Time Match 의 가장 빠른 기록 3개. 모든 맵을 통틀어 이 브라우저에 저장한다 */
export class Records {
  private best: BestTime[] = [];

  /** 저장소를 막아 둔 브라우저에서는 꺼내는 것부터 실패해서 함수로 받는다 */
  constructor(private readonly storage: () => Storage = () => localStorage) {
    this.load();
  }

  /** 다른 탭에서 바뀌었을 수 있어 보여 주거나 더하기 전에 다시 읽는다 */
  load(): readonly BestTime[] {
    try {
      this.best = clean(JSON.parse(this.storage().getItem(STORE) ?? '[]'));
    } catch { /* 저장소를 못 쓰면 이번에 달린 기록만 기억한다 */ }
    return this.best;
  }

  /** 몇 위에 들었는지 돌려준다. 못 들었으면 null. 기록이 같으면 먼저 세운 것이 위다 */
  add(time: number, seed: string): number | null {
    const at = this.load().filter((r) => r.time <= time).length;
    if (at >= KEEP) return null;
    this.best = [...this.best.slice(0, at), { time, seed }, ...this.best.slice(at)].slice(0, KEEP);
    try {
      this.storage().setItem(STORE, JSON.stringify(this.best));
    } catch { /* 저장 못 해도 게임은 된다 */ }
    return at + 1;
  }

  clear(): void {
    this.best = [];
    try {
      this.storage().removeItem(STORE);
    } catch { /* 저장된 것도 없다 */ }
  }
}
