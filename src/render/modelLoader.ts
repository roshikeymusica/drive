import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

/** public/models 의 압축된 모델을 불러온다. 실패하면 null 을 주고, 부른 쪽이 임시 모델을 쓴다. */
export class ModelLoader {
  private readonly loader = new GLTFLoader();

  constructor(renderer: THREE.WebGLRenderer) {
    const ktx2 = new KTX2Loader().setTranscoderPath(`${import.meta.env.BASE_URL}basis/`).detectSupport(renderer);
    this.loader.setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
  }

  async load(name: string): Promise<THREE.Group | null> {
    try {
      const { scene, parser } = await this.loader.loadAsync(`${import.meta.env.BASE_URL}models/${name}.glb`);
      // 그림을 못 풀어도 로더는 성공으로 친다. 하얀 모델이 나오지 않게 여기서 걸러 낸다
      const wantsMap = new Set<string>(
        ((parser.json.materials ?? []) as { name: string; pbrMetallicRoughness?: { baseColorTexture?: object; metallicRoughnessTexture?: object } }[])
          .filter((m) => m.pbrMetallicRoughness?.baseColorTexture || m.pbrMetallicRoughness?.metallicRoughnessTexture)
          .map((m) => m.name),
      );
      scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const m = o.material as THREE.MeshStandardMaterial;
        if (wantsMap.has(m.name) && !m.map && !m.roughnessMap) throw new Error(`재질 ${m.name} 의 그림이 없음`);
        for (const t of [m.map, m.normalMap, m.roughnessMap]) if (t) t.anisotropy = 8;
      });
      return scene;
    } catch (e) {
      console.warn(`모델 ${name} 을 불러오지 못해 임시 모델을 쓴다`, e);
      return null;
    }
  }
}
