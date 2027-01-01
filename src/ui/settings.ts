import { clamp } from '../core/math';
import { QUALITY, type Quality, type QualityName } from '../render/quality';

/** 메뉴에서 고른 값. 브라우저에 저장해 두고 다음에도 쓴다. */
export interface Settings {
  quality: QualityName;
  shadows: boolean;
  ssao: boolean;
  motionBlur: boolean;
  volume: number;
  engine: number;
  ambience: number;
  shake: number;
}

const STORE = 'drive.settings';

export function presetToggles(q: QualityName): Pick<Settings, 'shadows' | 'ssao' | 'motionBlur'> {
  const { shadows, ssao, motionBlur } = QUALITY[q];
  return { shadows, ssao, motionBlur };
}

/** 저장된 글자를 읽는다. 이상한 값은 버리고 기본값을 쓴다 */
export function parseSettings(text: string | null, guess: QualityName): Settings {
  let saved: Record<string, unknown> = {};
  try {
    const v: unknown = JSON.parse(text ?? '{}');
    if (v && typeof v === 'object') saved = v as Record<string, unknown>;
  } catch { /* 깨진 값이면 기본값으로 */ }
  const quality = typeof saved.quality === 'string' && Object.hasOwn(QUALITY, saved.quality) ? (saved.quality as QualityName) : guess;
  const out: Settings = { quality, ...presetToggles(quality), volume: 0.7, engine: 0.7, ambience: 0.8, shake: 1 };
  for (const key of ['shadows', 'ssao', 'motionBlur'] as const) if (typeof saved[key] === 'boolean') out[key] = saved[key];
  for (const key of ['volume', 'engine', 'ambience', 'shake'] as const) {
    const v = saved[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = clamp(v, 0, 1);
  }
  return out;
}

export function loadSettings(guess: () => QualityName): Settings {
  let text: string | null = null;
  try { text = localStorage.getItem(STORE); } catch { /* 저장소를 못 쓰는 환경 */ }
  return parseSettings(text, guess());
}

export function saveSettings(s: Settings): void {
  try { localStorage.setItem(STORE, JSON.stringify(s)); } catch { /* 저장 못 해도 게임은 된다 */ }
}

export function effectiveQuality(s: Settings): Quality {
  return { ...QUALITY[s.quality], shadows: s.shadows, ssao: s.ssao, motionBlur: s.motionBlur };
}
