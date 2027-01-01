import { clamp } from '../core/math';

export type QualityName = 'low' | 'medium' | 'high';

export interface Quality {
  label: string;
  maxPixelRatio: number;
  msaa: number;
  shadowSize: number;
  shadowRange: number; // 그림자가 생기는 반경(m)
  ssao: boolean;
  motionBlur: boolean;
  grassRange: number;
  grassAmount: number;
}

export const QUALITY: Record<QualityName, Quality> = {
  low: { label: '낮음', maxPixelRatio: 1, msaa: 0, shadowSize: 1024, shadowRange: 40, ssao: false, motionBlur: false, grassRange: 40, grassAmount: 0.3 },
  medium: { label: '중간', maxPixelRatio: 1.25, msaa: 4, shadowSize: 2048, shadowRange: 85, ssao: false, motionBlur: true, grassRange: 70, grassAmount: 0.6 },
  high: { label: '높음', maxPixelRatio: 2, msaa: 4, shadowSize: 4096, shadowRange: 140, ssao: true, motionBlur: true, grassRange: 100, grassAmount: 1 },
};

const STORE = 'drive.quality';

/** 저장된 선택이 없으면 그래픽카드 이름을 보고 고른다 */
export function initialQuality(gl: WebGLRenderingContext | WebGL2RenderingContext): QualityName {
  try {
    const saved = localStorage.getItem(STORE);
    if (saved && saved in QUALITY) return saved as QualityName;
  } catch { /* 저장소를 못 쓰면 추측한다 */ }
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  if (/RTX|RX [6-9]\d{3}|Apple M\d/i.test(name)) return 'high';
  if (/SwiftShader|llvmpipe|Basic Render/i.test(name)) return 'low';
  return 'medium';
}

export function saveQuality(name: QualityName): void {
  try { localStorage.setItem(STORE, name); } catch { /* 다음에 다시 고르면 된다 */ }
}

/**
 * 프레임이 떨어지면 해상도를 낮추고, 여유가 생기면 천천히 되돌린다.
 * 되돌렸다가 바로 다시 느려지면 다음 시도까지 더 오래 기다린다.
 */
export class AutoResolution {
  scale = 1;
  private refresh = 60;
  private time = 0;
  private frames = 0;
  private sinceChange = 0;
  private patience = 4;
  private raised = false;

  constructor(private readonly min = 0.5) {}

  reset(): void {
    this.scale = 1;
    this.time = this.frames = this.sinceChange = 0;
    this.patience = 4;
    this.raised = false;
  }

  /** 프레임마다 부른다. 배율이 바뀌었으면 true */
  tick(frameTime: number): boolean {
    if (frameTime > 0.25) return false; // 탭을 벗어났다 온 경우
    this.time += frameTime;
    this.frames++;
    if (this.time < 0.5) return false;
    const fps = this.frames / this.time;
    this.sinceChange += this.time;
    this.time = this.frames = 0;
    this.refresh = Math.max(this.refresh, Math.min(fps, 240));
    const target = clamp(this.refresh * 0.8, 50, 100);

    if (fps < target && this.scale > this.min && this.sinceChange > 0.9) {
      this.patience = this.raised ? Math.min(this.patience * 2, 60) : this.patience;
      return this.change(Math.max(this.min, this.scale * clamp(Math.sqrt(fps / target), 0.75, 0.94)), false);
    }
    if (fps > target * 1.08 && this.scale < 1 && this.sinceChange > this.patience) {
      return this.change(Math.min(1, this.scale + 0.08), true);
    }
    return false;
  }

  private change(scale: number, raised: boolean): boolean {
    this.scale = scale;
    this.raised = raised;
    this.sinceChange = 0;
    return true;
  }
}
