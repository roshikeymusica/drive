import { readAddresses } from './address';
import type { Link } from './door';

const TEXT = { negotiated: true, id: 1 } as const;
export const FAST = { negotiated: true, id: 100, ordered: false, maxRetransmits: 0 } as const;
/** 밀린 것이 이보다 많으면 그 순간의 상태는 건너뛴다 (바이트) */
export const CLOGGED = 4000;
const WAIT = 15000; // 이만큼 기다려도 이어지지 않으면 막힌 쌍으로 본다 (ms)

/** 잇는 중인 연결 */
export interface Dial {
  /** 상대가 보낸 연결 정보 */
  hear(text: string): void;
  close(): void;
}
/**
 * 방 안의 두 사람을 직접 잇는다. 연결 정보는 say 로 상대에게 전한다(방장을 거친다).
 * 이어지면 done 에 선을, 안 되면 null 을 준다.
 */
export type Dialer = (offer: boolean, say: (text: string) => void, done: (link: Link | null) => void) => Dial;

/** ice 는 PeerJS 가 쓰는 것과 같은 무료 서버 목록 */
export const dialer = (ice: () => Promise<RTCConfiguration>): Dialer => (offer, say, done) => {
  let pc: RTCPeerConnection | null = null;
  let over = false;
  let ended = false;
  const heard: string[] = [];
  /** 상대의 설명을 받기 전에 온 주소들 */
  let early: RTCIceCandidateInit[] = [];
  const finish = (link: Link | null) => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    if (!link) pc?.close();
    done(link);
  };
  const timer = setTimeout(() => finish(null), WAIT);
  /** 온 차례대로 하나씩 처리한다 */
  let work = ice().then((config) => {
    if (ended) return;
    pc = new RTCPeerConnection(config);
    wire(pc, finish, () => finish(null));
    pc.onicecandidate = ({ candidate }) => { if (candidate) say(JSON.stringify({ c: candidate })); };
    if (offer) return describe();
  }).catch(() => finish(null));
  const describe = async () => {
    await pc!.setLocalDescription();
    say(JSON.stringify({ d: pc!.localDescription }));
  };
  const take = async (text: string) => {
    if (!pc || ended) return;
    const m = JSON.parse(text) as { c?: RTCIceCandidateInit; d?: RTCSessionDescriptionInit };
    if (m.c) {
      if (pc.remoteDescription) await pc.addIceCandidate(m.c).catch(() => {});
      else early.push(m.c);
    } else if (m.d && m.d.type === (offer ? 'answer' : 'offer') && !pc.remoteDescription) {
      await pc.setRemoteDescription(m.d);
      for (const c of early.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      if (!offer) await describe();
    }
  };
  return {
    hear: (text) => {
      heard.push(text);
      work = work.then(() => take(heard.shift()!)).catch(() => finish(null));
    },
    close: () => {
      ended = true;
      early = [];
      if (!over) finish(null);
    },
  };
};

/** 꼭 가는 길과 빠른 길이 모두 열리면 ready 를 부른다 */
function wire(pc: RTCPeerConnection, ready: (link: Link) => void, fail: () => void): void {
  const none = () => {};
  const text = pc.createDataChannel('text', TEXT);
  const fast = pc.createDataChannel('fast', FAST);
  fast.binaryType = 'arraybuffer';
  let closed = false;
  const link: Link = {
    onText: none, onFast: none, onClose: none,
    send: (t) => { if (text.readyState === 'open') text.send(t); },
    fast: (d) => { if (fast.readyState === 'open' && fast.bufferedAmount < CLOGGED) fast.send(d); },
    close: () => {
      if (closed) return;
      closed = true;
      // 마지막 말이 나갈 시간을 준다
      setTimeout(() => pc.close(), 300);
    },
    addresses: () => readAddresses(pc),
  };
  const lost = () => {
    fail();
    if (closed) return;
    closed = true;
    pc.close();
    link.onClose();
  };
  let open = 0;
  for (const c of [text, fast]) {
    c.onopen = () => { if (++open === 2) ready(link); };
    c.onclose = lost;
  }
  text.onmessage = (e) => link.onText(e.data);
  fast.onmessage = (e) => link.onFast(e.data);
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') lost(); };
}
