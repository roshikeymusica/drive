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
};
