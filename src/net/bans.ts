import { ipKey, type Addresses } from './address';

const STORE = 'drive.bans';
const MAX = 200;
export const MEMO_MAX = 40;

export interface Ban {
  name: string;
  /** 추가한 시각 (ms) */
  at: number;
  /** 브라우저의 무작위 ID. 직접 추가한 것은 없다 */
  id: string | null;
  ips: string[];
  memo: string;
}

/** 나와 공인 IP 가 같으면 같은 공유기를 쓰는 사람이라 IP 로는 막지 않는다. 내 것을 몰라서 견줄 수 없을 때도 막지 않는다 */
export function bannable({ theirs, mine }: Addresses): string[] {
  const home = mine.map((ip) => ipKey(ip)!);
  const v6 = (key: string) => key.includes(':');
  return theirs.filter((ip) => {
    const key = ipKey(ip)!;
    return !home.includes(key) && home.some((k) => v6(k) === v6(key));
  });
}

/** 막힌 사람들의 ID 와 IP. 저장하지 않는다 */
export class Shut {
  private readonly ids = new Set<string>();
  private readonly keys = new Set<string>();

  add(id: string | null, ips: readonly string[]): void {
    if (id) this.ids.add(id);
    for (const ip of ips) this.keys.add(ipKey(ip)!);
  }
  has(id: string, a: Addresses): boolean {
    return this.ids.has(id) || bannable(a).some((ip) => this.keys.has(ipKey(ip)!));
  }
}

function read(x: unknown): Ban | null {
  if (typeof x !== 'object' || x === null) return null;
  const { name, at, id, ips, memo } = x as Record<string, unknown>;
  if (typeof name !== 'string' || typeof at !== 'number' || !Number.isFinite(at) || !(id === null || typeof id === 'string') || typeof memo !== 'string' || !Array.isArray(ips)) return null;
  return { name, at, id, memo, ips: ips.filter((ip): ip is string => typeof ip === 'string' && ipKey(ip) !== null) };
}

/** 방장의 블랙리스트. 이 브라우저에만 저장하고 아무에게도 보내지 않는다 */
export class Blacklist {
  private list: Ban[] = [];

  constructor(private readonly store: Pick<Storage, 'getItem' | 'setItem'> | null) {
    this.load();
  }
  /** 다른 창에서 고쳤을 수 있어서 쓰기 전에 다시 읽는다 */
  private load(): void {
    try {
      const raw: unknown = JSON.parse(this.store?.getItem(STORE) ?? 'null');
      if (Array.isArray(raw)) this.list = raw.map(read).filter((b) => b !== null);
    } catch { /* 저장소를 못 쓰면 열려 있는 동안만 기억한다 */ }
  }
  private save(): void {
    try {
      this.store?.setItem(STORE, JSON.stringify(this.list));
    } catch { /* 위와 같다 */ }
  }

  /** 최근에 추가한 것부터 */
  get all(): readonly Ban[] {
    this.load();
    return [...this.list].reverse();
  }
  add(ban: Ban): void {
    this.load();
    this.list.push(ban);
    this.list = this.list.slice(-MAX);
    this.save();
  }
  /** 직접 추가한다. IP 가 아니면 'bad', 이미 있으면 'same' */
  addIp(text: string, at: number): 'ok' | 'bad' | 'same' {
    const ip = text.trim();
    const key = ipKey(ip);
    if (!key) return 'bad';
    if (this.all.some((b) => b.ips.some((x) => ipKey(x) === key))) return 'same';
    this.add({ name: '직접 추가', at, id: null, ips: [ip], memo: '' });
    return 'ok';
  }
  private find(ban: Ban): number {
    this.load();
    return this.list.findIndex((b) => b.at === ban.at && b.id === ban.id && b.ips.join() === ban.ips.join());
  }
  remove(ban: Ban): void {
    const i = this.find(ban);
    if (i < 0) return;
    this.list.splice(i, 1);
    this.save();
  }
  setMemo(ban: Ban, memo: string): void {
    const i = this.find(ban);
    if (i < 0) return;
    this.list[i]!.memo = memo.trim().slice(0, MEMO_MAX);
    this.save();
  }
  has(id: string, a: Addresses): boolean {
    const shut = new Shut();
    for (const b of this.all) shut.add(b.id, b.ips);
    return shut.has(id, a);
  }
}
