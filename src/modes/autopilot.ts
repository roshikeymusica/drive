import { AI } from '../config/ai';
import { defaultTuning } from '../config/tuning';
import type { CarInput, CarState } from '../vehicle/physics';
import { Driver } from './driver';
import type { Rivals } from './field';
import type { Race } from './race';
import { trackOf, type Track } from './track';

/** 결승선을 통과한 내 차를 AI 운전사에게 맡긴다 */
export class Autopilot {
  keys: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };
  private readonly track: Track;
  private readonly driver: Driver;
  private tick = 0;

  constructor(private readonly race: Race, private readonly field: Rivals | null, car: CarState, seed: number) {
    this.track = field?.track ?? trackOf(race.course);
    this.driver = new Driver(seed, AI.count, 'normal', this.track, defaultTuning(), this.track.aside(race.me.dist, car.x, car.z));
  }

  step(dt: number, car: CarState): void {
    if (this.tick++ % AI.think !== 0) return;
    const { me } = this.race;
    const seen = this.track.see(me.dist, car);
    this.keys = this.driver.think(dt * AI.think, car, seen, this.field?.near(seen.s) ?? [], me);
  }
}
