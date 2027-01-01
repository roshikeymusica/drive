/** 훨씬 작아지는 압축(ETC1S). 크기를 줄이는 것보다 선명하지만 색이 조금 뭉친다. 요철 그림에는 쓰지 않는다 */
const SMALL = { isUASTC: false, enableRDO: false, needSupercompression: false, qualityLevel: 255, compressionLevel: 2 };

/** 모델마다 줄일 삼각형 수(메시 이름의 앞부분 기준)와 붙일 그림 */
export const MODELS = {
  car: {
    triangles: { paint: 23000, trim: 33000, glass: 2500, headlight: 1200, brake: 500, wheel: 6600, caliper: 600 },
    error: 0.004,
    lock: ['paint', 'glass'], // 서로 맞물리는 차체와 유리의 가장자리는 지킨다
    ktx2: { isUASTC: true, enableRDO: true, rdoQualityLevel: 1.5, needSupercompression: true },
    textures: {
      paint: { color: 'car_paint_color.png', orm: 'car_paint_orm.png', occlusion: true, coat: 0.05 },
      trim: { orm: 'car_palette.png' },
    },
  },
  roadside: {
    ktx2: { isUASTC: true, enableRDO: true, rdoQualityLevel: 1.5, needSupercompression: true },
    textures: {
      roadside: { color: 'roadside_color.png', orm: 'roadside_orm.png' },
      asphalt: { color: 'asphalt_color.png', normal: 'asphalt_normal.png' },
    },
  },
  nature: {
    // 가까운 모형은 블렌더에서 이미 줄였고, 여기서 중간과 먼 모형을 만든다
    triangles: Object.fromEntries(['rock_a', 'rock_b', 'rock_c', 'rock_d', 'rock_e', 'cliff_a', 'cliff_b', 'cliff_c'].flatMap((n) => [[`${n}_mid`, 1000], [`${n}_far`, 220]])),
    error: 0.3,
    flags: ['Permissive'], // 멀리서만 쓰니 펼친 그림의 경계가 조금 어긋나도 된다
    ktx2: { isUASTC: true, enableRDO: true, rdoQualityLevel: 3, needSupercompression: true },
    each: { 'rock_atlas_color.png': SMALL, 'cliff_atlas_color.png': SMALL },
    textures: {
      foliage: { color: 'foliage_color.png', normal: 'foliage_normal_s.png' },
      rock: { color: 'rock_atlas_color.png', normal: 'rock_atlas_normal_s.png' },
      cliff: { color: 'cliff_atlas_color.png', normal: 'cliff_atlas_normal_s.png' },
      ground: { color: 'cliff_color.png', normal: 'cliff_normal.png' },
      billboard: { color: 'billboard_color.png', normal: 'billboard_normal_s.png' },
    },
  },
  structures: {
    later: true, // 달리는 동안 받는다
    triangles: {
      arch_mid: 5500, arch_far: 1200, rest_mid: 7000, rest_far: 1600, portal_mid: 2500, lighthouse_mid: 3200,
      house_a_mid: 4500, house_b_mid: 4500, house_c_mid: 4500, deck_mid: 700, bore_mid: 1100,
    },
    error: 0.05,
    lockUV: 2240 / 3072, // 이 아래 그림(창문, 문, 조명)을 쓰는 낱장은 지우지 않는다
    flags: ['Permissive'],
    ktx2: { isUASTC: true, enableRDO: true, rdoQualityLevel: 4, needSupercompression: true },
    each: { 'structure_color.png': SMALL, 'structure_normal.png': { scale: 0.5 } },
    textures: { structure: { color: 'structure_color.png', orm: 'structure_orm.png', normal: 'structure_normal.png' } },
  },
};
