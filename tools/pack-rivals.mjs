// 상대 차 모델: public/models/car.glb 를 가까운 것(약 1.5만)과 먼 것(약 2천 삼각형)으로 줄여 rivals.glb 에 넣는다.
// 그림은 넣지 않는다. 게임이 내 차의 재질을 같이 쓴다.
// 실행: npm run rivals (차 모델을 다시 만들었을 때)
import { stat } from 'node:fs/promises';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { dequantize, quantize, reorder } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const path = (name) => new URL(`../public/models/${name}.glb`, import.meta.url).pathname;

// [모델 안의 이름들, 가까운 것, 먼 것]
const PARTS = {
  paint: [['paint'], 6600, 950],
  trim: [['trim'], 3240, 350],
  label: [['label'], 163, 0], // 번호판. 가까운 것에만 그대로 넣는다
  glass: [['glass'], 700, 110],
  headlight: [['headlight'], 300, 40],
  brake_light: [['brake_light'], 200, 40],
  wheel: [['wheel_mesh'], 950, 125], // 한 짝. 나머지는 돌려서 쓴다
};
const WIDTH = { POSITION: 3, NORMAL: 3, TEXCOORD_0: 2, COLOR_0: 3 };

const src = await io.read(path('car'));
await src.transform(dequantize());
const nodes = new Map(src.getRoot().listNodes().map((n) => [n.getName(), n]));

/** 부품들을 한 덩어리로 모은다. 자리는 차체나 바퀴 중심에서 잰 것 */
function gather(names) {
  const out = { index: [], material: '' };
  let base = 0;
  for (const name of names) {
    const node = nodes.get(name);
    const m = node.getMatrix();
    const scale = Math.hypot(m[0], m[1], m[2]);
    for (const p of node.getMesh().listPrimitives()) {
      out.material = p.getMaterial().getName();
      const count = p.getAttribute('POSITION').getCount();
      for (const [key, n] of Object.entries(WIDTH)) {
        const a = p.getAttribute(key);
        if (!a) continue;
        const list = (out[key] ??= []);
        for (let i = 0; i < count; i++) {
          const e = a.getElement(i, []);
          if (key === 'POSITION' || key === 'NORMAL') {
            const at = key === 'POSITION' ? [m[12], m[13], m[14]] : [0, 0, 0];
            const k = key === 'POSITION' ? 1 : 1 / scale;
            list.push(...[0, 1, 2].map((r) => (m[r] * e[0] + m[r + 4] * e[1] + m[r + 8] * e[2]) * k + at[r]));
          } else list.push(...e.slice(0, n));
        }
      }
      for (const i of p.getIndices().getArray()) out.index.push(i + base);
      base += count;
    }
  }
  return out;
}

function simplify(part, target) {
  const index = new Uint32Array(part.index);
  const pos = new Float32Array(part.POSITION);
  const count = pos.length / 3;
  const extra = ['NORMAL', 'COLOR_0', 'TEXCOORD_0'].filter((k) => part[k]);
  const stride = extra.reduce((s, k) => s + WIDTH[k], 0);
  const data = new Float32Array(count * stride);
  const weights = [];
  let at = 0;
  for (const k of extra) {
    for (let i = 0; i < count; i++) for (let c = 0; c < WIDTH[k]; c++) data[i * stride + at + c] = part[k][i * WIDTH[k] + c];
    for (let c = 0; c < WIDTH[k]; c++) weights.push(k === 'NORMAL' ? 0.4 : 0.3);
    at += WIDTH[k];
  }
  let [out] = MeshoptSimplifier.simplifyWithAttributes(index, pos, 3, data, stride, weights, null, target * 3, 0.2, ['Prune', 'Permissive']);
  if (out.length / 3 > target * 1.3) [out] = MeshoptSimplifier.simplifySloppy(out, pos, 3, null, target * 3, 1);
  return out;
}

const doc = new Document();
const buffer = doc.createBuffer();
const scene = doc.createScene();
const materials = new Map();
for (const [k, level] of ['near', 'far'].entries()) {
  let total = 0;
  for (const [name, [from, ...targets]] of Object.entries(PARTS)) {
    if (!targets[k]) continue;
    const part = gather(from);
    const index = part.index.length / 3 <= targets[k] ? part.index : simplify(part, targets[k]);
    const used = new Map();
    const small = Uint32Array.from(index, (i) => used.get(i) ?? (used.set(i, used.size), used.size - 1));
    const prim = doc.createPrimitive().setIndices(doc.createAccessor().setType('SCALAR').setArray(small).setBuffer(buffer));
    for (const [key, n] of Object.entries(WIDTH)) {
      if (!part[key]) continue;
      const a = new Float32Array(used.size * n);
      for (const [old, i] of used) for (let c = 0; c < n; c++) a[i * n + c] = part[key][old * n + c];
      prim.setAttribute(key, doc.createAccessor().setType(`VEC${n}`).setArray(a).setBuffer(buffer));
    }
    if (!materials.has(part.material)) materials.set(part.material, doc.createMaterial(part.material));
    prim.setMaterial(materials.get(part.material));
    scene.addChild(doc.createNode(`${level}_${name}`).setMesh(doc.createMesh(`${level}_${name}`).addPrimitive(prim)));
    total += (index.length / 3) * (name === 'wheel' ? 4 : 1);
    console.log(`  ${level} ${name}: ${part.index.length / 3} → ${index.length / 3}`);
  }
  console.log(`${level}: 한 대에 삼각형 ${total}`);
}
await doc.transform(
  reorder({ encoder: MeshoptEncoder, target: 'size' }),
  quantize({ quantizationVolume: 'scene', quantizePosition: 14, quantizeNormal: 10, quantizeTexcoord: 13, quantizeColor: 8 }),
);
doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
await io.write(path('rivals'), doc);
console.log(`rivals.glb ${((await stat(path('rivals'))).size / 1024).toFixed(0)} KB`);
