import type { DataConnection, PeerOptions } from 'peerjs';
import type { Link } from './session';

/** 방을 찾고 두 브라우저를 잇는 일은 PeerJS 와 그 무료 중계 서버에 맡긴다 */
const PREFIX = 'roshikey-drive-';
const WAIT = 20000; // 이만큼 기다려도 이어지지 않으면 막힌 것으로 본다 (ms)
const RETRY = 3000;
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';
const FAST = { negotiated: true, id: 100, ordered: false, maxRetransmits: 0 } as const;
const CLOGGED = 4000; // 밀린 것이 이보다 많으면 그 순간의 상태는 건너뛴다 (바이트)

/** missing: 없는 방, blocked: 서버나 네트워크 문제 */
export type Trouble = 'missing' | 'blocked';
export interface Room { close(): void }
interface RoomEvents {
  onLink(link: Link): void;
  onTrouble(why: Trouble): void;
}

export const isRoomCode = (s: string | null): s is string => !!s && /^[a-z0-9]{12}$/.test(s);

function newCode(): string {
  // 링크를 모르는 사람이 맞힐 수 없게 진짜 무작위로 만든다
  return [...crypto.getRandomValues(new Uint32Array(12))].map((n) => LETTERS[n % LETTERS.length]).join('');
}

/** 확인할 때는 VITE_PEER=localhost:9000 처럼 내 컴퓨터의 중계 서버를 쓸 수 있다 */
function options(): PeerOptions {
  const [host, port] = (import.meta.env.VITE_PEER as string | undefined)?.split(':') ?? [];
  return host ? { debug: 0, host, port: Number(port), path: '/', secure: false, config: { iceServers: [] } } : { debug: 0 };
}

/** 이어진 연결을 꼭 가는 길 하나와 빠른 길 하나로 만든다 */
function wire(conn: DataConnection): Link {
  const none = () => {};
  const fast = conn.peerConnection.createDataChannel('fast', FAST);
  fast.binaryType = 'arraybuffer';
  const link: Link = {
    onText: none, onFast: none, onClose: none,
    send: (text) => { if (conn.open) void conn.send(text); },
    fast: (data) => { if (fast.readyState === 'open' && fast.bufferedAmount < CLOGGED) fast.send(data); },
    close: () => conn.close({ flush: true }),
  };
  fast.onmessage = (e) => link.onFast(e.data);
  conn.on('data', (d) => link.onText(d));
  conn.on('close', () => link.onClose());
  conn.on('error', () => link.onClose());
  return link;
}

/** 방을 만든다. 한 명이 들어와 있는 동안 온 사람은 돌려보낸다 */
export function openRoom(on: RoomEvents & { onCode(code: string): void }): Room {
  let closed = false;
  let stop = () => {};
  void import('peerjs').then(({ Peer }) => {
    if (closed) return;
    const code = newCode();
    const peer = new Peer(PREFIX + code, options());
    stop = () => peer.destroy();
    let ready = false;
    let guest: DataConnection | null = null;
    const giveUp = setTimeout(() => fail(), WAIT);
    const fail = () => {
      if (closed || ready) return;
      closed = true;
      peer.destroy();
      on.onTrouble('blocked');
    };
    peer.on('open', () => {
      clearTimeout(giveUp);
      if (!ready) on.onCode(code);
      ready = true;
    });
    peer.on('error', fail);
    // 중계 서버와 잠깐 끊겨도 방은 그대로 둔다. 이미 이어진 친구와는 상관없다
    peer.on('disconnected', () => { if (ready) setTimeout(() => { if (!closed && !peer.destroyed && peer.disconnected) peer.reconnect(); }, RETRY); });
    peer.on('connection', (conn) => conn.on('open', () => {
      if (guest?.open) {
        void conn.send(JSON.stringify({ t: 'full' }));
        setTimeout(() => conn.close(), 1000);
        return;
      }
      guest = conn;
      on.onLink(wire(conn));
    }));
  }, () => { if (!closed) on.onTrouble('blocked'); });
  return { close: () => { closed = true; stop(); } };
}

export function joinRoom(code: string, on: RoomEvents): Room {
  let closed = false;
  let stop = () => {};
  void import('peerjs').then(({ Peer }) => {
    if (closed) return;
    const peer = new Peer(options());
    stop = () => peer.destroy();
    let linked = false;
    const fail = (why: Trouble) => {
      clearTimeout(giveUp);
      if (closed || linked) return;
      closed = true;
      peer.destroy();
      on.onTrouble(why);
    };
    const giveUp = setTimeout(() => fail('blocked'), WAIT);
    peer.on('error', (e) => fail(e.type === 'peer-unavailable' ? 'missing' : 'blocked'));
    peer.on('open', () => {
      const conn = peer.connect(PREFIX + code, { reliable: true, serialization: 'raw' });
      conn.on('error', () => fail('blocked'));
      conn.on('open', () => {
        if (closed) return;
        linked = true;
        clearTimeout(giveUp);
        on.onLink(wire(conn));
      });
    });
  }, () => { if (!closed) on.onTrouble('blocked'); });
  return { close: () => { closed = true; stop(); } };
}
