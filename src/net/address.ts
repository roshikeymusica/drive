/**
 * 상대의 공인 IP 를 연결 정보에서 읽는다. 추방할 때만 쓴다.
 * 중계로 이어지면 "지금 쓰는 상대 주소"는 중계 서버의 것이다. 그래서 그것 대신, 상대가 STUN 으로 알아내서 알려 온
 * 주소(srflx)를 읽고, 중계 주소로 한 번이라도 나온 것은 뺀다. Chromium 과 Firefox 로 시험한 결과는 MATCH_PLAN.md 에 있다.
 */
export interface Addresses {
  /** 상대의 공인 IP. 못 읽었으면 비어 있다 */
  theirs: string[];
  /** 나의 공인 IP. 같은 공유기를 쓰는지 볼 때 쓴다 */
  mine: string[];
}
interface Candidate { type: string; address: string }

/** IPv4 는 수 4개, IPv6 는 16비트 수 8개로. 아니면 null */
function parts(text: string): number[] | null {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (v4) {
    const n = v4.slice(1).map(Number);
    return n.every((x) => x < 256) ? n : null;
  }
  let t = text.toLowerCase().replace(/^\[|\]$|%.*$/g, '');
  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(t);
  if (tail) {
    const n = parts(tail[2]!);
    if (!n) return null;
    t = `${tail[1]}${(n[0]! * 256 + n[1]!).toString(16)}:${(n[2]! * 256 + n[3]!).toString(16)}`;
  }
  const sides = t.split('::');
  if (sides.length > 2 || !t.includes(':')) return null;
  const read = (s: string | undefined) => (s ? s.split(':') : []);
  const head = read(sides[0]);
  const end = read(sides[1]);
  const gap = 8 - head.length - end.length;
  if (sides.length === 2 ? gap < 1 : gap !== 0) return null;
  const all = [...head, ...Array<string>(gap).fill('0'), ...end];
  if (!all.every((h) => /^[0-9a-f]{1,4}$/.test(h))) return null;
  const n = all.map((h) => parseInt(h, 16));
  // IPv6 로 감싼 IPv4
  if (n.slice(0, 5).every((x) => x === 0) && n[5] === 0xffff) return [n[6]! >> 8, n[6]! & 255, n[7]! >> 8, n[7]! & 255];
  return n;
}

/** 같은 집인지 견줄 때 쓰는 글자. IPv6 는 집마다 받는 앞 64비트만 본다. IP 가 아니면 null */
export function ipKey(text: string): string | null {
  const n = parts(text.trim());
  if (!n) return null;
  return n.length === 4 ? n.join('.') : `${n.slice(0, 4).map((x) => x.toString(16)).join(':')}::/64`;
}

/** 인터넷에서 보이는 주소인지. 집 안이나 통신사 안에서만 쓰는 주소는 여러 집이 같이 쓴다 */
export function isPublic(text: string): boolean {
  const n = parts(text);
  if (!n) return false;
  const [a, b] = n as [number, number];
  if (n.length === 8) return (a & 0xe000) === 0x2000 && !(a === 0x2001 && b === 0xdb8);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168));
}

/** SDP 의 a=candidate 줄에서 */
function fromSdp(sdp: string): Candidate[] {
  return [...sdp.matchAll(/^a=candidate:(.*)$/gm)].map((m) => {
    const p = m[1]!.trim().split(' ');
    return { address: p[4] ?? '', type: p[7] ?? '' };
  });
}

/** 후보들에서 공인 IP 만 고른다. relays 는 중계 서버의 주소 */
function pick(all: readonly Candidate[], relays: ReadonlySet<string>): string[] {
  const out = new Map<string, string>();
  for (const { type, address } of all) {
    const key = ipKey(address);
    if (type !== 'relay' && key && isPublic(address) && !relays.has(key) && !out.has(key)) out.set(key, address);
  }
  return [...out.values()];
}

export function addressesOf(theirSdp: string, mySdp: string, stats: readonly { type: string; candidateType?: string; address?: string | null; ip?: string | null }[] = []): Addresses {
  const side = (type: string, sdp: string): Candidate[] => [
    ...fromSdp(sdp),
    ...stats.filter((s) => s.type === type).map((s) => ({ type: s.candidateType ?? '', address: s.address ?? s.ip ?? '' })),
  ];
  const theirs = side('remote-candidate', theirSdp);
  const mine = side('local-candidate', mySdp);
  const relays = new Set([...theirs, ...mine].filter((c) => c.type === 'relay').map((c) => ipKey(c.address)!));
  // prflx 는 상대가 알려 준 적 없이 들어온 주소라 중계 서버의 것일 수 있다
  const known = (c: Candidate) => c.type === 'srflx' || c.type === 'host';
  return { theirs: pick(theirs.filter(known), relays), mine: pick(mine.filter(known), relays) };
}

export async function readAddresses(pc: RTCPeerConnection): Promise<Addresses> {
  const stats: Parameters<typeof addressesOf>[2] = await pc.getStats().then((s) => {
    const all: object[] = [];
    s.forEach((r: object) => all.push(r));
    return all as never;
  }, () => []);
  return addressesOf(pc.remoteDescription?.sdp ?? '', pc.localDescription?.sdp ?? '', stats);
}
