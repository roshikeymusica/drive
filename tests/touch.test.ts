import { describe, expect, it } from 'vitest';
import { guessQuality } from '../src/render/quality';
import { anchorOf, steerOf } from '../src/ui/touch';

describe('터치 조작', () => {
  it('왼쪽으로 밀면 왼쪽(+1), 오른쪽으로 밀면 오른쪽(-1)이고 살짝 떨리는 것은 무시한다', () => {
    expect(steerOf(3)).toBe(0);
    expect(steerOf(-3)).toBe(0);
    expect(steerOf(-64)).toBe(1);
    expect(steerOf(200)).toBe(-1);
    expect(steerOf(-30)).toBeGreaterThan(0);
    expect(steerOf(-30)).toBeLessThan(0.5);
  });

  it('끝까지 밀고 나서 되돌리면 얼마나 더 밀었든 바로 풀린다', () => {
    const from = anchorOf(100, 400);
    expect(steerOf(400 - from)).toBe(-1);
    expect(Math.abs(steerOf(380 - from))).toBeLessThan(0.7);
    expect(anchorOf(100, 130)).toBe(100);
  });

  it('휴대폰은 그래픽을 낮음으로 시작한다', () => {
    expect(guessQuality({} as WebGLRenderingContext, true)).toBe('low');
  });
});
