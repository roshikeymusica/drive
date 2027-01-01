// 블렌더가 뽑은 assets/build/*_raw.glb 를 게임용으로 줄여 public/models/ 에 넣는다.
//   삼각형 줄이기 → 재질에 구운 그림 붙이기 → 텍스처 KTX2, 메시 Meshopt 압축
// 실행: npm run models [이름...]
//   --preview: 확인용 페이지(dist-preview)에 넣을 것. KTX2 를 못 푸는 환경이라 WebP 를 쓴다
import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMaterialsClearcoat } from '@gltf-transform/extensions';
import { dedup, prune, quantize, reorder, textureCompress, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { ktx2Parallel } from './encode-ktx2.mjs';
import { MODELS } from './models.config.mjs';

const BUILD = new URL('../assets/build/', import.meta.url);
const PREVIEW = process.argv.includes('--preview');
const OUT = new URL(PREVIEW ? '../dist-preview/models/' : '../public/models/', import.meta.url);

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

const KEY = (a, i) => `${Math.round(a[i * 3] * 2e4)},${Math.round(a[i * 3 + 1] * 2e4)},${Math.round(a[i * 3 + 2] * 2e4)}`;

/** 열린 가장자리에 있는 점들의 위치. 옆 부품도 이 자리의 점은 움직이지 않아야 틈이 안 생긴다 */
function borderPoints(prim, into) {
  const index = prim.getIndices().getArray();
  const pos = prim.getAttribute('POSITION').getArray();
  const edges = new Map();
  for (let i = 0; i < index.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const e = [KEY(pos, index[i + k]), KEY(pos, index[i + ((k + 1) % 3)])].sort().join('|');
      edges.set(e, (edges.get(e) ?? 0) + 1);
    }
  }
  for (const [e, n] of edges) if (n === 1) for (const p of e.split('|')) into.add(p);
}

/** 곡면의 법선과 색이 덜 망가지는 쪽으로 삼각형을 합친다. 가장자리는 옆 부품과 맞물리니 건드리지 않는다 */
function simplify(prim, target, error, fixed, flags, lockUV = 2) {
  const index = new Uint32Array(prim.getIndices().getArray());
  if (index.length / 3 <= target) return index.length / 3;
  const attribute = (name) => prim.getAttribute(name);
  const pos = new Float32Array(attribute('POSITION').getArray());
  const count = pos.length / 3;
  const extra = [['NORMAL', 3, 0.6], ['COLOR_0', 3, 0.5]].filter(([n]) => attribute(n));
  const stride = extra.reduce((s, [, n]) => s + n, 0);
  const data = new Float32Array(count * stride);
  const weights = [];
  let at = 0;
  for (const [name, n, w] of extra) {
    const a = attribute(name);
    const el = [];
    for (let i = 0; i < count; i++) {
      a.getElement(i, el);
      for (let k = 0; k < n; k++) data[i * stride + at + k] = el[k];
    }
    for (let k = 0; k < n; k++) weights.push(w);
    at += n;
  }
  const uv = attribute('TEXCOORD_0');
  const locks = Uint8Array.from({ length: count }, (_, i) => (fixed.has(KEY(pos, i)) || (uv && uv.getElement(i, [])[1] > lockUV) ? 1 : 0));
  const [out] = MeshoptSimplifier.simplifyWithAttributes(index, pos, 3, data, stride, weights, locks, Math.floor(target) * 3, error, flags);
  prim.getIndices().setArray(new Uint32Array(out));
  return out.length / 3;
}

const triangles = (doc) => {
  let n = 0;
  doc.getRoot().listScenes()[0].traverse((node) => {
    for (const p of node.getMesh()?.listPrimitives() ?? []) n += p.getIndices().getCount() / 3;
  });
  return n;
};

async function pack(name, spec) {
  const doc = await io.read(new URL(`${name}_raw.glb`, BUILD).pathname);
  const root = doc.getRoot();
  await doc.transform(weld());
  const before = triangles(doc);
  const fixed = new Set();
  for (const mesh of root.listMeshes()) if (spec.lock?.some((k) => mesh.getName().startsWith(k))) mesh.listPrimitives().forEach((p) => borderPoints(p, fixed));
  for (const mesh of root.listMeshes()) {
    const key = Object.keys(spec.triangles ?? {}).find((k) => mesh.getName().startsWith(k));
    for (const prim of mesh.listPrimitives()) {
      if (key) console.log(`  ${mesh.getName()}: ${prim.getIndices().getCount() / 3} → ${simplify(prim, spec.triangles[key], spec.error ?? 0.002, fixed, /_(mid|far)$/.test(mesh.getName()) ? spec.flags ?? [] : [], spec.lockUV)}`);
    }
  }
  for (const [material, use] of Object.entries(spec.textures ?? {})) {
    const mat = root.listMaterials().find((m) => m.getName() === material);
    if (!mat) throw new Error(`${name}: 재질 ${material} 이 없음`);
    const load = async (file) => doc.createTexture(file).setImage(new Uint8Array(await readFile(new URL(file, BUILD)))).setMimeType('image/png').setURI(file);
    mat.setEmissiveFactor([0, 0, 0]); // 블렌더에서 확인용으로 켠 빛은 게임 셰이더가 대신한다
    if (use.color) mat.setBaseColorTexture(await load(use.color)).setBaseColorFactor([1, 1, 1, 1]);
    if (use.normal) mat.setNormalTexture(await load(use.normal));
    if (use.orm) {
      const t = await load(use.orm);
      mat.setMetallicRoughnessTexture(t).setMetallicFactor(1).setRoughnessFactor(1);
      if (use.occlusion) mat.setOcclusionTexture(t);
      if (use.coat) {
        const ext = doc.createExtension(KHRMaterialsClearcoat);
        mat.setExtension('KHR_materials_clearcoat', ext.createClearcoat().setClearcoatFactor(1).setClearcoatRoughnessFactor(use.coat).setClearcoatTexture(t));
      }
    }
  }
  await doc.transform(
    dedup(), prune({ keepAttributes: false, keepLeaves: true }),
    PREVIEW ? textureCompress({ encoder: sharp, targetFormat: 'webp', quality: 92 }) : ktx2Parallel(spec.ktx2, spec.each),
    reorder({ encoder: MeshoptEncoder, target: 'size' }),
    // 모든 부품이 같은 눈금을 써야 맞닿은 곳에 틈이 안 생긴다
    quantize({ quantizationVolume: 'scene', quantizePosition: 16, quantizeNormal: 10, quantizeTexcoord: 13, quantizeColor: 8 }),
  );
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  const file = new URL(`${name}.glb`, OUT).pathname;
  await io.write(file, doc);
  console.log(`${name}.glb  삼각형 ${before} → ${triangles(doc)},  ${((await stat(file)).size / 1024).toFixed(0)} KB`);
}

await mkdir(OUT, { recursive: true });
const wanted = process.argv.slice(2).filter((a) => !a.startsWith('--'));
for (const [name, spec] of Object.entries(MODELS)) if (!wanted.length || wanted.includes(name)) await pack(name, spec);

// 처음 로딩에 받는 양의 한도
const sizes = await Promise.all((await readdir(OUT)).filter((f) => !MODELS[f.replace('.glb', '')]?.later).map(async (f) => (await stat(new URL(f, OUT))).size));
const total = sizes.reduce((a, b) => a + b, 0) / 1024 / 1024;
console.log(`처음에 받는 모델 ${total.toFixed(1)} MB`);
if (total > 29) throw new Error('처음에 받는 모델이 29MB 를 넘는다');
