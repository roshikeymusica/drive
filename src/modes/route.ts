import { MODES, type ModeId } from './modes';

/** 주소의 ? 뒤에 적는 값과 화면을 잇는다. */
export const MAX_SEED = 40;

export type Route =
  /** soon: 아직 없는 모드의 주소로 들어왔을 때 그 모드 */
  | { screen: 'title'; soon: ModeId | null }
  /** room: 친구가 보낸 방 링크로 들어왔을 때 그 코드 */
  | { screen: 'play'; mode: ModeId; seed: string | null; room?: string };

export function readRoute(search: string): Route {
  const q = new URLSearchParams(search);
  const seed = q.get('seed')?.trim().slice(0, MAX_SEED) || null;
  const asked = MODES.find((m) => m.id === q.get('mode'));
  if (asked && !asked.ready) return { screen: 'title', soon: asked.id };
  const mode = asked?.id ?? 'free';
  const room = q.get('room')?.slice(0, MAX_SEED);
  if ((mode === 'duel' || mode === 'custom') && room) return { screen: 'play', mode, seed, room };
  // 시드만 있는 주소는 예전부터 공유된 링크라 바로 달린다
  return asked || seed ? { screen: 'play', mode, seed } : { screen: 'title', soon: null };
}

/** 그 화면의 주소. at 이 null 이면 메인 화면. 게임과 상관없는 값은 그대로 둔다 */
export function addressOf(href: string, at: { mode: ModeId; seed: string; room?: string | null } | null): string {
  const url = new URL(href);
  for (const key of ['mode', 'seed', 'room']) url.searchParams.delete(key);
  if (at) {
    if (at.mode !== 'free') url.searchParams.set('mode', at.mode);
    // 친구 방은 시드를 방장이 정한다
    if (at.room) url.searchParams.set('room', at.room);
    else url.searchParams.set('seed', at.seed);
  }
  return url.href;
}
