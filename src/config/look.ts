/** 화면 분위기를 정하는 값. 빛의 세기는 모두 같은 단위라 SUN_POWER 하나로 함께 밝아진다. */
export const LOOK = {
  sunElevation: 5.2, // 도. 낮을수록 늦은 노을
  sunAzimuth: -52, // 도. 길 앞(+Z)에서 바다 쪽(-)으로
  sunPower: 20,
  redness: 1.45, // 공기가 푸른빛을 흩어 내는 정도. 높을수록 해와 지평선이 붉다
  ozone: 2.6, // 초록빛을 걸러서 하늘을 보랏빛 쪽으로 민다
  haze: 1.1, // 공기 중 먼지. 해 주변이 번지고 하늘이 노래진다
  fogDensity: 0.00042,
  seaFogDensity: 0.0011, // 낮게 깔린 안개
  seaFogHeight: 38, // 그 안개의 두께(m)
  envIntensity: 1,
  exposure: 0.6,
  bloom: 0.075,
  saturation: 1.1,
  vignette: 0.32,
} as const;
