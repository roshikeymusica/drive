import { clamp, lerp, smoothstep } from '../core/math';
import { hash } from '../core/random';
import { Gearbox } from './gearbox';

/** 녹음 파일 없이 모든 소리를 그 자리에서 만든다. */
export interface SoundState {
  speed: number;
  topSpeed: number;
  throttle: number;
  /** 미끄러지는 정도 0..1 */
  slide: number;
  paved: boolean;
  grounded: boolean;
  scrape: number;
  /** 부스트를 쓰는 중이면 1 */
  boost: number;
  /** 파도가 가까운 정도 0..1, 들리는 쪽 -1(왼)..1(오른) */
  sea: number;
  /** 빗소리 0..1 */
  rain: number;
  seaPan: number;
  underwater: boolean;
  /** 시간이 흐르는 빠르기. 느려지면 모든 소리가 낮아진다 */
  rate: number;
}

export interface Volumes { master: number; engine: number; ambience: number }

export type Shot = 'crack' | 'thud' | 'splash' | 'tick' | 'go' | 'starter' | 'full' | 'boost' | 'pad';

export class Sound {
  private readonly gearbox = new Gearbox();
  private readonly out: GainNode;
  private readonly muffle: BiquadFilterNode;
  private readonly engineBus: GainNode;
  private readonly ambienceBus: GainNode;
  private readonly noise: AudioBuffer;
  private readonly oscs: { node: OscillatorNode; ratio: number }[] = [];
  private readonly engineGain: GainNode;
  private readonly engineTone: BiquadFilterNode;
  private readonly intake: Loop;
  private readonly wind: Loop;
  private readonly windHigh: Loop;
  private readonly screech: Loop;
  private readonly screech2: Loop;
  private readonly gravel: Loop;
  private readonly rail: Loop;
  private readonly jet: Loop;
  private readonly jetLow: Loop;
  private readonly surf: Loop;
  private readonly rain: Loop;
  private readonly surfPan: StereoPannerNode;
  private time = 0;
  private readonly loops: Loop[] = [];
  /** 필터를 완전히 연 상태. 장치가 낼 수 있는 가장 높은 소리보다 조금 아래 */
  private readonly open: number;

  constructor(private readonly ctx: BaseAudioContext) {
    this.open = Math.min(20000, ctx.sampleRate * 0.45);
    this.noise = makeNoise(ctx);
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.ratio.value = 8;
    this.out = gain(ctx, 0);
    this.muffle = filter(ctx, 'lowpass', this.open, 0.5);
    this.muffle.connect(this.out).connect(limiter).connect(ctx.destination);
    this.engineBus = gain(ctx, 1);
    this.ambienceBus = gain(ctx, 1);
    this.engineBus.connect(this.muffle);
    this.ambienceBus.connect(this.muffle);

    // 엔진: 6기통처럼 3의 배수 배음이 강한 파형을 살짝 어긋나게 겹치고 찌그러뜨린다
    const n = 40;
    const real = new Float32Array(n);
    const imag = new Float32Array(n);
    for (let k = 1; k < n; k++) {
      const strong = k % 3 === 0 ? 1 : 0.16;
      const a = hash(31, k, 0) * Math.PI * 2;
      real[k] = (Math.cos(a) * strong) / k ** 0.75;
      imag[k] = (Math.sin(a) * strong) / k ** 0.75;
    }
    const wave = ctx.createPeriodicWave(real, imag);
    const drive = ctx.createWaveShaper();
    drive.curve = new Float32Array(Array.from({ length: 1025 }, (_, i) => Math.tanh((i / 512 - 1) * 2.4) * 0.8));
    this.engineTone = filter(ctx, 'lowpass', 600, 0.9);
    this.engineGain = gain(ctx, 0);
    for (const [ratio, level] of [[1, 0.5], [1.006, 0.35], [0.5, 0.3]] as const) {
      const node = ctx.createOscillator();
      node.setPeriodicWave(wave);
      node.connect(gain(ctx, level)).connect(drive);
      node.start();
      this.oscs.push({ node, ratio });
    }
    drive.connect(this.engineTone).connect(this.engineGain).connect(this.engineBus);

    const loop = (type: BiquadFilterType, freq: number, q: number, to: AudioNode, rate = 1) => {
      const l = new Loop(ctx, this.noise, type, freq, q, to, rate);
      this.loops.push(l);
      return l;
    };
    this.intake = loop('bandpass', 500, 0.8, this.engineBus);
    this.wind = loop('lowpass', 300, 0.4, this.ambienceBus, 0.9);
    this.windHigh = loop('bandpass', 1400, 0.5, this.ambienceBus, 1.1);
    this.screech = loop('bandpass', 820, 9, this.engineBus);
    this.screech2 = loop('bandpass', 1260, 12, this.engineBus, 1.07);
    this.gravel = loop('lowpass', 420, 0.7, this.engineBus, 0.7);
    this.rail = loop('bandpass', 2600, 2.5, this.engineBus, 1.2);
    this.jet = loop('bandpass', 1500, 0.9, this.engineBus, 1.15);
    this.jetLow = loop('lowpass', 260, 0.8, this.engineBus, 0.8);
    this.surfPan = ctx.createStereoPanner();
    this.surfPan.connect(this.ambienceBus);
    this.surf = loop('lowpass', 520, 0.3, this.surfPan, 0.6);
    this.rain = loop('bandpass', 3400, 0.35, this.ambienceBus, 1.3);
  }

  setVolumes(v: Volumes): void {
    const now = this.ctx.currentTime;
    // 귀는 세기를 곱셈으로 느끼니 제곱해서 눈금과 체감을 맞춘다
    this.out.gain.setTargetAtTime(v.master ** 2 * 1.6, now, 0.05);
    this.engineBus.gain.setTargetAtTime(v.engine ** 2 * 1.5, now, 0.05);
    this.ambienceBus.gain.setTargetAtTime(v.ambience ** 2 * 1.5, now, 0.05);
  }

  update(s: SoundState, dt: number): void {
    const now = this.ctx.currentTime;
    this.time += dt;
    const to = (p: AudioParam, v: number, t = 0.05) => p.setTargetAtTime(v, now, t);
    // 시간만큼 다 낮추면 작은 스피커에서 안 들려서 절반만(0.25배속이면 한 옥타브) 낮춘다
    const pitch = Math.sqrt(s.rate);
    for (const l of this.loops) l.pitch(now, pitch);
    const v01 = clamp(s.speed / s.topSpeed, 0, 1.1);
    this.gearbox.update(v01, s.throttle, s.slide, dt);
    const { rpm, cut } = this.gearbox;
    const load = s.throttle * (1 - cut * 0.8);

    const cycle = (950 + rpm * 6100) / 120; // 엔진이 한 번 도는 주기의 진동수
    for (const o of this.oscs) to(o.node.frequency, cycle * o.ratio * pitch, 0.025);
    to(this.engineTone.frequency, lerp(220, 750, rpm) + load * lerp(350, 2300, rpm), 0.06);
    to(this.engineGain.gain, lerp(0.1, 0.17, rpm) + load * 0.15, 0.05);
    this.intake.set(now, load * lerp(0.03, 0.1, rpm), lerp(350, 1100, rpm));

    const gust = 1 + 0.16 * Math.sin(this.time * 0.9) * Math.sin(this.time * 0.37 + 1);
    this.wind.set(now, v01 ** 1.7 * 0.62 * gust + 0.015, lerp(160, 900, v01), 0.12);
    this.windHigh.set(now, v01 ** 2.6 * 0.24 * gust, lerp(700, 1900, v01), 0.12);

    const onRoad = s.grounded && s.paved ? 1 : 0;
    const wobble = Math.sin(this.time * 23) * 25 + Math.sin(this.time * 7.3) * 40;
    const slide = smoothstep(0.12, 0.8, s.slide) * onRoad;
    this.screech.set(now, slide * 0.75, 760 + slide * 140 + wobble, 0.04);
    this.screech2.set(now, slide * slide * 0.5, 1190 + slide * 190 + wobble * 1.6, 0.04);
    const rough = s.grounded && !s.paved ? clamp(s.speed / 22, 0, 1) : 0;
    this.gravel.set(now, rough * (0.5 + s.slide * 0.3), lerp(240, 620, rough));
    this.rail.set(now, s.scrape * 0.42, 2100 + v01 * 1500 + wobble * 5, 0.03);

    this.jet.set(now, s.boost * 0.3, 1300 + v01 * 900 + wobble * 3, s.boost ? 0.08 : 0.25);
    this.jetLow.set(now, s.boost * 0.5, 230 + wobble, s.boost ? 0.08 : 0.25);

    // 파도: 밀려왔다 빠지는 리듬
    const swell = 0.5 + 0.5 * Math.sin(this.time * 0.72 + Math.sin(this.time * 0.19) * 2);
    this.surf.set(now, s.sea * lerp(0.12, 0.42, swell ** 1.6), lerp(330, 900, swell), 0.25);
    this.rain.set(now, s.rain * 0.3, 3400, 0.3);
    to(this.surfPan.pan, clamp(s.seaPan, -1, 1) * 0.75, 0.15);
    to(this.muffle.frequency, s.underwater ? 320 : s.rate < 1 ? lerp(700, 9000, s.rate) : this.open, s.underwater ? 0.06 : 0.2);
  }

  /** 한 번 나는 소리. strength 0..1 */
  play(shot: Shot, strength: number): void {
    const t = this.ctx.currentTime;
    const k = clamp(strength, 0.15, 1);
    if (shot === 'crack') {
      // 줄기가 꺾이는 연속된 딱 소리, 그 뒤에 잎이 쓸리는 소리
      for (let i = 0; i < 5; i++) this.hit(t + i * 0.028 + hash(3, i, 0) * 0.02, 'bandpass', 900 + hash(3, i, 1) * 1700, 1.5, k * (0.9 - i * 0.13), 0.05);
      this.hit(t, 'lowpass', 260, 0.7, k * 1.1, 0.22);
      this.hit(t + 0.08, 'highpass', 2400, 0.3, k * 0.16, 1.1);
      this.tone(t, 120, 48, k * 0.5, 0.2);
      this.hit(t + 0.75, 'lowpass', 190, 0.7, k * 0.45, 0.35); // 땅에 쿵
    } else if (shot === 'thud') {
      this.tone(t, 110, 38, k * 0.9, 0.28);
      this.hit(t, 'lowpass', 700, 0.7, k * 0.9, 0.16);
      this.hit(t, 'bandpass', 2300, 3, k * 0.35, 0.22);
    } else if (shot === 'tick') {
      this.tone(t, 620, 600, k * 0.35, 0.16);
    } else if (shot === 'go') {
      this.tone(t, 1240, 1200, k * 0.4, 0.5);
      this.tone(t, 620, 600, k * 0.25, 0.5);
    } else if (shot === 'full') {
      // 바가 가득 찼다는 맑은 두 음
      this.tone(t, 880, 875, k * 0.22, 0.14);
      this.tone(t + 0.1, 1320, 1315, k * 0.24, 0.3);
    } else if (shot === 'pad') {
      this.tone(t, 520, 1040, k * 0.3, 0.16);
      this.hit(t, 'bandpass', 2400, 1.2, k * 0.25, 0.12);
    } else if (shot === 'boost') {
      this.hit(t, 'bandpass', 900, 0.6, k * 0.9, 0.4);
      this.tone(t, 70, 190, k * 0.7, 0.35);
    } else if (shot === 'starter') {
      // 시동 모터가 도는 소리, 끝에 엔진이 붙는 소리
      for (let i = 0; i < 6; i++) {
        this.hit(t + 0.06 + i * 0.125, 'bandpass', 520 + (i % 2) * 90, 2.5, k * 0.5, 0.09);
        this.tone(t + 0.06 + i * 0.125, 105, 78, k * 0.3, 0.09);
      }
      this.tone(t + 0.85, 60, 150, k * 0.6, 0.3);
      this.hit(t + 0.85, 'lowpass', 600, 0.7, k * 0.5, 0.3);
    } else {
      this.hit(t, 'lowpass', 1500, 0.4, k * 1.1, 0.9);
      this.hit(t + 0.1, 'bandpass', 3200, 0.5, k * 0.3, 1.1);
      this.tone(t, 90, 32, k * 0.7, 0.45);
    }
  }

  private hit(at: number, type: BiquadFilterType, freq: number, q: number, level: number, decay: number): void {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    const g = envelope(this.ctx, at, level, decay);
    src.connect(filter(this.ctx, type, freq, q)).connect(g).connect(this.out);
    src.start(at, hash(5, Math.floor(at * 1000), 0) * 2, decay * 6);
  }

  private tone(at: number, from: number, to: number, level: number, decay: number): void {
    const o = this.ctx.createOscillator();
    o.frequency.setValueAtTime(from, at);
    o.frequency.exponentialRampToValueAtTime(to, at + decay);
    o.connect(envelope(this.ctx, at, level, decay)).connect(this.out);
    o.start(at);
    o.stop(at + decay * 6);
  }
}

/** 계속 흐르는 잡음 하나와 그 색깔(필터), 세기 */
class Loop {
  private readonly f: BiquadFilterNode;
  private readonly g: GainNode;
  private readonly speed: AudioParam;
  private bend = 1;

  constructor(ctx: BaseAudioContext, buffer: AudioBuffer, type: BiquadFilterType, freq: number, q: number, to: AudioNode, private readonly rate: number) {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.playbackRate.value = rate;
    this.speed = src.playbackRate;
    this.f = filter(ctx, type, freq, q);
    this.g = gain(ctx, 0);
    src.connect(this.f).connect(this.g).connect(to);
    src.start(0, (freq % 7) / 3);
  }

  set(now: number, level: number, freq: number, t = 0.06): void {
    this.g.gain.setTargetAtTime(level, now, t);
    this.f.frequency.setTargetAtTime(freq * this.bend, now, t);
  }

  /** 낮게 늘어진 소리로 바꾼다. 1 이 원래 높이 */
  pitch(now: number, k: number): void {
    if (k === this.bend) return;
    this.bend = k;
    this.speed.setTargetAtTime(this.rate * k, now, 0.05);
  }
}

function gain(ctx: BaseAudioContext, value: number): GainNode {
  const g = ctx.createGain();
  g.gain.value = value;
  return g;
}

function filter(ctx: BaseAudioContext, type: BiquadFilterType, freq: number, q: number): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  return f;
}

function envelope(ctx: BaseAudioContext, at: number, level: number, decay: number): GainNode {
  const g = gain(ctx, 0);
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(level, at + 0.004);
  g.gain.setTargetAtTime(0, at + 0.006, decay / 2.5);
  return g;
}

function makeNoise(ctx: BaseAudioContext): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * 3);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let low = 0;
  for (let i = 0; i < n; i++) {
    const w = hash(77, i, 0) * 2 - 1;
    low = low * 0.97 + w * 0.03;
    d[i] = w * 0.45 + low * 2.4; // 낮은 쪽이 두툼한 잡음
  }
  // 이음매에서 딸깍거리지 않게 끝을 처음과 섞는다
  const fade = 4000;
  for (let i = 0; i < fade; i++) d[n - fade + i] = lerp(d[n - fade + i]!, d[i]! * (i / fade), i / fade);
  return buf;
}
