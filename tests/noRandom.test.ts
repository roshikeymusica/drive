import { expect, it } from 'vitest';

// 파일 내용을 글자로 읽어 온다
const files = import.meta.glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

it('게임 코드 어디에서도 Math.random 을 부르지 않는다', () => {
  const code = Object.entries(files).map(([path, text]) => [path, text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')] as const);
  expect(code.length).toBeGreaterThan(5);
  expect(code.filter(([, text]) => /Math\s*\.\s*random/.test(text)).map(([path]) => path)).toEqual([]);
});
