import type { DataConnection, PeerOptions } from 'peerjs';
import { readAddresses } from './address';
import { CLOGGED, FAST, dialer } from './dial';
import type { Link } from './door';

/** 방을 찾고 두 브라우저를 잇는 일은 PeerJS 와 그 무료 중계 서버에 맡긴다 */
/** Duel 과 Custom Match 의 방은 서로 찾지 못하게 이름을 다르게 짓는다 */
const PREFIX = { duel: 'roshikey-drive-', custom: 'roshikey-drive-custom-' } as const;
export type RoomKind = keyof typeof PREFIX;
const WAIT = 20000; // 이만큼 기다려도 이어지지 않으면 막힌 것으로 본다 (ms)
const AGAIN = 6000; // 이만큼 답이 없으면 한 번 더 건다
const RETRY = 3000;
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';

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

/** 방 안의 사람끼리 직접 이을 때도 PeerJS 와 같은 무료 서버로 길을 찾는다 */
export const dial = dialer(async () => options().config as RTCConfiguration | undefined ?? (await import('peerjs')).util.defaultConfig);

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
    addresses: () => readAddresses(conn.peerConnection),
  };
  fast.onmessage = (e) => link.onFast(e.data);
  conn.on('data', (d) => link.onText(d));
  conn.on('close', () => link.onClose());
  conn.on('error', () => link.onClose());
  return link;
}

export interface OpenRoom extends Room {
  /** 링크를 바꾼다. 새 코드가 생기면 onCode 를 부르고, 전 코드로는 더 들어올 수 없다. 이미 이어진 사람은 그대로다 */
  renew(): void;
}

/** 방을 만든다. 온 사람을 들여보낼지는 부르는 쪽(door.ts)이 정한다 */
export function openRoom(kind: RoomKind, on: RoomEvents & { onCode(code: string): void }): OpenRoom {
  let closed = false;
  /** 지금의 코드를 맡은 것. 바꾼 뒤에도 그 코드로 들어온 사람이 쓰고 있어서 끝까지 둔다 */
  let current: import('peerjs').Peer | null = null;
  const all: import('peerjs').Peer[] = [];
  let busy = false;
  const open = () => {
    if (closed || busy) return;
    busy = true;
    void import('peerjs').then(({ Peer }) => {
      if (closed) return;
      const code = newCode();
      const peer = new Peer(PREFIX[kind] + code, options());
      all.push(peer);
      let ready = false;
      const fail = () => {
        if (closed || ready) return;
        ready = true;
        busy = false;
        clearTimeout(giveUp);
        peer.destroy();
        on.onTrouble('blocked');
      };
      const giveUp = setTimeout(fail, WAIT);
      peer.on('open', () => {
        clearTimeout(giveUp);
        if (ready || closed) return;
        ready = true;
        busy = false;
        const old = current;
        current = peer;
        old?.disconnect();
        on.onCode(code);
      });
      peer.on('error', fail);
      // 중계 서버와 잠깐 끊겨도 방은 그대로 둔다. 이미 이어진 친구와는 상관없다
      peer.on('disconnected', () => { if (peer === current) setTimeout(() => { if (!closed && peer === current && !peer.destroyed && peer.disconnected) peer.reconnect(); }, RETRY); });
      peer.on('connection', (conn) => {
        if (peer !== current) return conn.close();
        conn.on('open', () => on.onLink(wire(conn)));
      });
    }, () => { busy = false; if (!closed) on.onTrouble('blocked'); });
  };
  open();
  return {
    renew: open,
    close: () => {
      closed = true;
      // 나간다는 말이 도착할 시간을 준다
      for (const p of all) p.disconnect();
      setTimeout(() => all.forEach((p) => p.destroy()), 500);
    },
  };
}

export function joinRoom(kind: RoomKind, code: string, on: RoomEvents): Room {
  let closed = false;
  let linked = false;
  let giveUp: ReturnType<typeof setTimeout> | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  const peers: import('peerjs').Peer[] = [];
  const drop = (but?: import('peerjs').Peer) => { for (const p of peers) if (p !== but) p.destroy(); };
  const fail = (why: Trouble) => {
    clearTimeout(giveUp);
    clearTimeout(again);
    if (closed || linked) return;
    closed = true;
    drop();
    on.onTrouble(why);
  };
  void import('peerjs').then(({ Peer }) => {
    if (closed) return;
    giveUp = setTimeout(() => fail('blocked'), WAIT);
    let dead = 0;
    /** 첫 접속이 잘못되거나 답이 없으면, 기다리던 것은 그대로 두고 새로 접속해서 건다. 먼저 이어진 것을 쓴다 */
    const call = () => {
      const peer = new Peer(options());
      peers.push(peer);
      clearTimeout(again);
      again = setTimeout(call, AGAIN);
      let failed = false;
      const wrong = () => {
        if (closed || linked || failed) return;
        failed = true;
        peer.destroy();
        if (++dead < peers.length) return;
        if (dead > 1) return fail('blocked');
        clearTimeout(again);
        again = setTimeout(call, 1000);
      };
      peer.on('error', (e) => (e.type === 'peer-unavailable' ? fail('missing') : wrong()));
      peer.on('open', () => {
        const conn = peer.connect(PREFIX[kind] + code, { reliable: true, serialization: 'raw' });
        conn.on('error', wrong);
        conn.on('open', () => {
          if (closed || linked) return;
          linked = true;
          clearTimeout(giveUp);
          clearTimeout(again);
          drop(peer);
          on.onLink(wire(conn));
        });
      });
    };
    call();
  }, () => fail('blocked'));
  return {
    close: () => {
      closed = true;
      clearTimeout(giveUp);
      clearTimeout(again);
      drop();
    },
  };
}
