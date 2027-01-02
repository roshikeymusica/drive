import type { SkyId, TimeId } from '../world/gen/weather';

/** 화면 분위기를 정하는 값. 빛의 세기는 모두 같은 단위라 SUN_POWER 하나로 함께 밝아진다. */
export const LOOK = {
  sunAzimuth: -52, // 도. 길 앞(+Z)에서 바다 쪽(-)으로
  seaFogHeight: 38, // 그 안개의 두께(m)
  envIntensity: 1,
  exposure: 0.6,
  bloom: 0.075,
  saturation: 1.1,
  vignette: 0.32,
  /** 그늘에 도는 보랏빛이 밤과 터널에서 남는 정도. 그대로 두면 검은 곳이 밝게 떠 보인다 */
  lift: 0.06,
} as const;

type RGB = readonly [number, number, number];

/** 시간대마다 다른 빛. 밤에는 해 대신 달이 뜬다 */
export const TIME_LOOK: Record<TimeId, {
  elevation: number; // 해의 높이(도). 낮을수록 늦은 노을
  power: number;
  redness: number; // 공기가 푸른빛을 흩어 내는 정도. 높을수록 해와 지평선이 붉다
  ozone: number; // 초록빛을 걸러서 하늘을 보랏빛 쪽으로 민다
  haze: number; // 공기 중 먼지. 해 주변이 번지고 하늘이 노래진다
  veil: RGB; // 안개와 비구름의 색
  dim: number; // 햇빛과 상관없이 정해 둔 색(물, 연기, 땅에서 올라오는 빛)의 밝기
  night: number; // 1 이면 전조등과 가로등이 길을 비추고 별이 뜬다
}> = {
  dusk: { elevation: 5.2, power: 20, redness: 1.45, ozone: 2.6, haze: 1.1, veil: [0.5, 0.36, 0.33], dim: 1, night: 0 },
  dawn: { elevation: 3.2, power: 15, redness: 0.85, ozone: 2.4, haze: 0.45, veil: [0.36, 0.42, 0.52], dim: 0.85, night: 0 },
  // 달빛은 윤곽만 겨우 보일 만큼이고, 길은 전조등과 가로등이 비춘다
  night: { elevation: 34, power: 0.55, redness: 0.8, ozone: 1, haze: 0.4, veil: [0.024, 0.028, 0.036], dim: 0.04, night: 1 },
};

/** 날씨마다 다른 빛과 안개 */
export const SKY_LOOK: Record<SkyId, {
  sun: number; // 구름을 뚫고 오는 햇빛
  veil: number; // 하늘을 덮는 정도
  shade: number; // 덮은 구름의 밝기
  fog: number;
  seaFog: number; // 낮게 깔린 안개
  wet: number;
}> = {
  clear: { sun: 1, veil: 0, shade: 1, fog: 0.00042, seaFog: 0.0011, wet: 0 },
  // 최고 속도(초속 75m)에서 4초 앞인 300m 까지는 길이 보여야 한다
  fog: { sun: 0.22, veil: 0.9, shade: 1, fog: 0.0038, seaFog: 0.0016, wet: 0 },
  rain: { sun: 0.14, veil: 0.92, shade: 0.6, fog: 0.0016, seaFog: 0.0012, wet: 1 },
};
