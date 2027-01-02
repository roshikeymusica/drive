import { ahead, formatTime, type Progress } from './race';

export interface Entry { name: string; racer: Progress; mine: boolean }
export interface Standing { place: number; name: string; note: string; mine: boolean }

/** 그 순간의 순위표. 통과한 차는 통과한 순서로, 나머지는 더 멀리 간 순서로 세운다 */
export function standings(entries: readonly Entry[], length: number, gaveUp: boolean): Standing[] {
  return [...entries]
    .sort((a, b) => (ahead(a.racer, b.racer) ? -1 : ahead(b.racer, a.racer) ? 1 : 0))
    .map(({ name, racer, mine }, i) => ({
      place: i + 1, name, mine,
      note: mine && gaveUp ? '포기'
        : racer.finish !== null ? formatTime(racer.finish)
          : `${gapText(length - racer.dist)}`,
    }));
}

/** 결승선까지 남은 거리 */
export function gapText(m: number): string {
  return `${m < 1000 ? `${Math.max(1, Math.ceil(m))} m` : `${(m / 1000).toFixed(1)} km`} 남음`;
}
