import { generateChunk } from './gen/chunk';
import { Terrain } from './gen/terrain';

/** 화면과 따로 돌아가는 일꾼. 청크를 계산해서 돌려주기만 한다. */
export interface ChunkRequest { epoch: number; seed: number; cx: number; cz: number; lod: number }

let terrain: Terrain | null = null;

self.onmessage = (e: MessageEvent<ChunkRequest>) => {
  const { epoch, seed, cx, cz, lod } = e.data;
  if (terrain?.seed !== seed) terrain = new Terrain(seed);
  const data = generateChunk(terrain, cx, cz, lod);
  const buffers = new Set<ArrayBufferLike>();
  const collect = (group: object | null) => {
    for (const v of Object.values(group ?? {})) if (ArrayBuffer.isView(v)) buffers.add(v.buffer);
  };
  collect(data.ground);
  collect(data.road);
  Object.values(data.props).forEach(collect);
  (self as unknown as Worker).postMessage({ epoch, data }, [...buffers] as ArrayBuffer[]);
};
