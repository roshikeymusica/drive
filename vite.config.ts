import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// 보통 빌드: roshikey.com/drive/ 에 올릴 파일을 dist/ 에 만든다.
// preview 모드: 확인용으로 모든 걸 HTML 파일 하나에 합쳐 dist-preview/ 에 만든다.
export default defineConfig(({ mode }) =>
  mode === 'preview'
    ? { base: './', plugins: [viteSingleFile()], build: { outDir: 'dist-preview' } }
    : { base: '/drive/', build: { chunkSizeWarningLimit: 1200 } },
);
