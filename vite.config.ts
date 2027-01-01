import { cpSync, createReadStream, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/** 압축 텍스처(KTX2)를 푸는 프로그램을 three 에서 그대로 가져와 basis/ 로 내보낸다 */
function basis(): Plugin {
  const from = fileURLToPath(new URL('./node_modules/three/examples/jsm/libs/basis/', import.meta.url));
  let out = '';
  return {
    name: 'basis-transcoder',
    configResolved(c) { out = c.build.outDir; },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = /\/basis\/(basis_transcoder\.(?:js|wasm))$/.exec(req.url ?? '')?.[1];
        if (file && existsSync(from + file)) createReadStream(from + file).pipe(res);
        else next();
      });
    },
    closeBundle() {
      for (const f of ['basis_transcoder.js', 'basis_transcoder.wasm']) cpSync(from + f, `${out}/basis/${f}`);
    },
  };
}

// 보통 빌드: roshikey.com/drive/ 에 올릴 파일을 dist/ 에 만든다.
// preview 모드: 확인용으로 코드를 HTML 파일 하나에 합쳐 dist-preview/ 에 만든다. 모델은 옆에 따로 둔다.
export default defineConfig(({ mode }) =>
  mode === 'preview'
    ? { base: './', plugins: [viteSingleFile(), basis()], build: { outDir: 'dist-preview' } }
    : { base: '/drive/', plugins: [basis()], build: { chunkSizeWarningLimit: 1200 } },
);
