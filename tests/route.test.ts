import { describe, expect, it, vi } from 'vitest';
import { addressOf, readRoute } from '../src/modes/route';

describe('주소로 여는 화면', () => {
  it('아무것도 없으면 메인 화면', () => {
    expect(readRoute('')).toEqual({ screen: 'title', soon: null });
    expect(readRoute('?seed=%20')).toEqual({ screen: 'title', soon: null });
  });
  it('이미 공유된 시드 링크는 Free 로 바로 시작한다', () => {
    expect(readRoute('?seed=abc')).toEqual({ screen: 'play', mode: 'free', seed: 'abc' });
    expect(readRoute(`?seed=${'a'.repeat(99)}`)).toMatchObject({ seed: 'a'.repeat(40) });
    expect(readRoute('?mode=toString&seed=abc')).toMatchObject({ mode: 'free', seed: 'abc' });
  });
  it('Time Match 주소는 그 준비 화면으로 간다', () => {
    expect(readRoute('?mode=time&seed=abc')).toEqual({ screen: 'play', mode: 'time', seed: 'abc' });
    expect(readRoute('?mode=time')).toEqual({ screen: 'play', mode: 'time', seed: null });
  });
  it('AI Match 는 배포판에서도 열린다', async () => {
    expect(readRoute('?mode=ai&seed=abc')).toEqual({ screen: 'play', mode: 'ai', seed: 'abc' });
    vi.stubEnv('DEV', false);
    vi.resetModules();
    const built = await import('../src/modes/route');
    vi.unstubAllEnvs();
    expect(built.readRoute('?mode=ai&seed=abc')).toEqual({ screen: 'play', mode: 'ai', seed: 'abc' });
  });
  it('Duel Match 주소는 그 준비 화면으로 간다', () => {
    expect(readRoute('?mode=duel&seed=abc')).toEqual({ screen: 'play', mode: 'duel', seed: 'abc' });
  });
  it('친구가 보낸 방 링크는 그 방으로 간다. 다른 모드에서는 방을 보지 않는다', () => {
    expect(readRoute('?mode=duel&room=abc')).toEqual({ screen: 'play', mode: 'duel', seed: null, room: 'abc' });
    expect(readRoute('?mode=ai&room=abc')).not.toHaveProperty('room');
  });
});

describe('화면에 맞는 주소', () => {
  const at = 'https://roshikey.com/drive/?mode=duel&room=x&seed=old';
  it('메인 화면에는 시드를 남기지 않는다', () => {
    expect(addressOf(at, null)).toBe('https://roshikey.com/drive/');
  });
  it('Free 는 시드만, AI Match 는 모드도 남긴다', () => {
    expect(addressOf(at, { mode: 'free', seed: 'abc' })).toBe('https://roshikey.com/drive/?seed=abc');
    expect(addressOf(at, { mode: 'ai', seed: 'abc' })).toBe('https://roshikey.com/drive/?mode=ai&seed=abc');
  });
  it('친구 방에는 시드 대신 방 코드만 남긴다', () => {
    expect(addressOf(at, { mode: 'duel', seed: 'abc', room: 'code' })).toBe('https://roshikey.com/drive/?mode=duel&room=code');
  });
});
