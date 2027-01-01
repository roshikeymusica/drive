// 그림을 KTX2 로 압축한다. 한 장에 수십 초가 걸려서 여러 장을 동시에 하고,
// 결과를 assets/build/ktx2 에 남겨 그림이 그대로면 다시 압축하지 않는다.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { KHRTextureBasisu } from '@gltf-transform/extensions';
import { listTextureSlots } from '@gltf-transform/functions';
import { encodeToKTX2 } from 'ktx2-encoder';
import sharp from 'sharp';

const CACHE = new URL('../assets/build/ktx2/', import.meta.url);

if (!isMainThread) {
  const imageDecoder = async (buffer) => {
    const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data: new Uint8Array(data), width: info.width, height: info.height };
  };
  const out = await encodeToKTX2(workerData.image, { ...workerData.options, imageDecoder });
  parentPort.postMessage(out);
}

const encode = (image, options) => new Promise((done, fail) => {
  const w = new Worker(fileURLToPath(import.meta.url), { workerData: { image, options } });
  w.once('message', (data) => { done(data); void w.terminate(); });
  w.once('error', fail);
});

const shrink = async (image, scale) => {
  const { width, height } = await sharp(image).metadata();
  return new Uint8Array(await sharp(image).resize(Math.round(width * scale), Math.round(height * scale), { kernel: 'lanczos3' }).png().toBuffer());
};

/** gltf-transform 단계. each 에는 그림마다 다르게 할 설정을 적는다. scale 은 크기를 줄이는 비율 */
export const ktx2Parallel = (options, each = {}) => async (doc) => {
  await mkdir(CACHE, { recursive: true });
  doc.createExtension(KHRTextureBasisu).setRequired(true);
  const jobs = doc.getRoot().listTextures().map((texture) => async () => {
    const slots = listTextureSlots(texture);
    const color = slots.some((s) => /baseColor|emissive/.test(s));
    const { scale, ...own } = each[texture.getName()] ?? {};
    const opt = { generateMipmap: true, ...options, ...own, isNormalMap: slots.includes('normalTexture'), isPerceptual: color, isSetKTX2SRGBTransferFunc: color };
    const image = scale ? await shrink(texture.getImage(), scale) : texture.getImage();
    const file = new URL(`${createHash('sha1').update(image).update(JSON.stringify(opt)).digest('hex')}.ktx2`, CACHE);
    const data = await readFile(file).catch(async () => {
      const fresh = await encode(image, opt);
      await writeFile(file, fresh);
      return fresh;
    });
    texture.setImage(new Uint8Array(data)).setMimeType('image/ktx2').setURI(texture.getURI().replace(/\.\w+$/, '.ktx2'));
  });
  await Promise.all(Array.from({ length: Math.max(1, availableParallelism() - 1) }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await job();
  }));
};
