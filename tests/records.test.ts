import { describe, expect, it } from 'vitest';
import { Records } from '../src/modes/records';

function store(first?: string) {
  const data = new Map<string, string>(first === undefined ? [] : [['drive.records.2', first]]);
  return () => ({
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
  }) as unknown as Storage;
}

describe('최고 기록', () => {
  it('길이 바뀌기 전의 옛 기록은 섞지 않고, 모두 지워도 그대로 둔다', () => {
    const old = JSON.stringify([{ time: 150, seed: '옛날' }]);
    const s = store()();
    s.setItem('drive.records', old);
    const r = new Records(() => s);
    expect(r.load()).toEqual([]);
    r.add(180, 'a');
    r.clear();
    expect(s.getItem('drive.records')).toBe(old);
  });

  it('빠른 순서로 3개만 남고, 몇 위인지 알려 준다', () => {
    const s = store();
    const r = new Records(s);
    expect(r.load()).toEqual([]);
    expect(r.add(180, 'a')).toBe(1);
    expect(r.add(200, 'b')).toBe(2);
    expect(r.add(170, 'c')).toBe(1);
    expect(r.add(210, 'd')).toBeNull();
    expect(r.add(190, 'a')).toBe(3);
    // 기록이 같으면 먼저 세운 것이 위
    expect(r.add(170, 'e')).toBe(2);
    const best = [{ time: 170, seed: 'c' }, { time: 170, seed: 'e' }, { time: 180, seed: 'a' }];
    expect(r.load()).toEqual(best);
    expect(new Records(s).load()).toEqual(best); // 새로고침
  });

  it('모두 지우면 다시 열어도 없다', () => {
    const s = store();
    const r = new Records(s);
    r.add(180, 'a');
    r.clear();
    expect(r.load()).toEqual([]);
    expect(new Records(s).load()).toEqual([]);
  });

  it('깨진 저장값은 걸러 낸다', () => {
    for (const bad of ['', '{', 'null', '{"time":1}', '5']) expect(new Records(store(bad)).load()).toEqual([]);
    const mixed = [null, 3, { time: '1', seed: 'a' }, { time: -1, seed: 'a' }, { time: 5 }, { time: 9, seed: 'x'.repeat(41) }, { time: 200, seed: 'ok', extra: 1 }, { time: 100, seed: '노을' }];
    expect(new Records(store(JSON.stringify(mixed))).load()).toEqual([{ time: 100, seed: '노을' }, { time: 200, seed: 'ok' }]);
  });

  it('저장이 막혀 있어도 켜 둔 동안은 기억한다', () => {
    const r = new Records(() => { throw new Error('막힘'); });
    expect(r.add(180, 'a')).toBe(1);
    expect(r.load()).toEqual([{ time: 180, seed: 'a' }]);
    r.clear();
    expect(r.load()).toEqual([]);
  });
});
