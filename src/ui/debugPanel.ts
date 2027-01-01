import GUI from 'lil-gui';
import { TUNING_DEFS, defaultTuning, type Tuning } from '../config/tuning';

const STORE = 'drive.tuning';

/** 브라우저에 저장해 둔 조절값을 불러온다. 없거나 깨졌으면 기본값. */
export function loadTuning(): Tuning {
  const t = defaultTuning();
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORE) ?? '{}');
    if (saved && typeof saved === 'object') {
      for (const [k, v] of Object.entries(saved)) {
        if (k in t && typeof v === 'number' && Number.isFinite(v)) t[k as keyof Tuning] = v;
      }
    }
  } catch { /* 저장소를 못 쓰는 환경이면 기본값으로 */ }
  return t;
}

/** 기본값에서 바꾼 것만 */
function changed(t: Tuning): Partial<Tuning> {
  const base = defaultTuning();
  return Object.fromEntries(Object.entries(t).filter(([k, v]) => v !== base[k as keyof Tuning]));
}

export class DebugPanel {
  private readonly gui = new GUI({ title: '조작감 조절' });
  readonly stats = { fps: 0, slip: 0, chunks: 0, km: 0, size: '' };

  constructor(tuning: Tuning) {
    const info = this.gui.addFolder('상태');
    info.add(this.stats, 'fps').name('FPS').listen().disable();
    info.add(this.stats, 'slip').name('미끄럼 각도 (도)').listen().disable();

    info.add(this.stats, 'chunks').name('불러온 청크').listen().disable();
    info.add(this.stats, 'size').name('그리는 해상도').listen().disable();
    info.add(this.stats, 'km').name('출발점에서 (km)').listen().disable();

    for (const [title, group] of Object.entries(TUNING_DEFS)) {
      const folder = this.gui.addFolder(title);
      for (const [key, [, min, max, step, label]] of Object.entries(group)) {
        folder.add(tuning, key as keyof Tuning, min, max, step).name(label);
      }
      if (title === '카메라' || title === '차체') folder.close();
    }
    const save = () => {
      try { localStorage.setItem(STORE, JSON.stringify(changed(tuning))); } catch { /* 저장 못 해도 게임은 된다 */ }
    };
    this.gui.onFinishChange(save);

    const actions = {
      copy: async () => {
        const text = JSON.stringify(changed(tuning), null, 2);
        try {
          await navigator.clipboard.writeText(text);
          copy.name('복사했어요');
        } catch {
          copy.name('복사가 막혀 있어요');
        }
        setTimeout(() => copy.name('바꾼 값 복사'), 1500);
      },
      reset: () => {
        Object.assign(tuning, defaultTuning());
        this.gui.controllersRecursive().forEach((c) => c.updateDisplay());
        save();
      },
    };
    const copy = this.gui.add(actions, 'copy').name('바꾼 값 복사');
    this.gui.add(actions, 'reset').name('전부 기본값으로');
    this.gui.hide();
  }

  hide(): void {
    this.gui.hide();
  }

  toggle(): void {
    this.gui.show(this.gui._hidden);
  }
}
