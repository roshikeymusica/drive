import { generateChunk } from './gen/chunk';
import { generateGrass } from './gen/grass';
import { Terrain } from './gen/terrain';
import { WorldGround } from './worldGround';

/** 화면과 따로 돌아가는 일꾼. 청크를 계산해서 돌려주기만 한다. */
export interface ChunkRequest { epoch: number; seed: number; walled: boolean; finish: number | null; cx: number; cz: number; lod: number }

export interface GrassRequest { epoch: number; seed: number; tx: number; tz: number }

let terrain: Terrain | null = null;
let ground: WorldGround | null = null;

self.onmessage = (e: MessageEvent<ChunkRequest | GrassRequest>) => {
  if ('tx' in e.data) {
    const { epoch, seed, tx, tz } = e.data;
    if (ground?.terrain.seed !== seed) ground = new WorldGround(seed);
    const data = generateGrass(ground, tx, tz);
    (self as unknown as Worker).postMessage({ epoch, data }, [data.blades.buffer as ArrayBuffer]);
    return;
  }
  const { epoch, seed, walled, finish, cx, cz, lod } = e.data;
  if (terrain?.seed !== seed || terrain.walled !== walled || terrain.road.finish !== finish) terrain = new Terrain(seed, walled, finish);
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
