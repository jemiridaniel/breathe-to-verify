import type { SessionPlan } from '../../core/challenge';
import type { Timeline } from '../../core/scorer';
import type { Sample } from '../../core/signal';

export interface ValidationUpdate {
  /** Session-clock seconds. */
  t: number;
  ok: boolean;
  /** SDK ValidationCode, or -1 for the simulator. */
  code: number;
  /** What to tell the person, in plain words. */
  message: string;
}

export interface SourceHandlers {
  onSamples(samples: Sample[]): void;
  onBreathingRate(bpm: number): void;
  onPulse(bpm: number): void;
  onValidation(update: ValidationUpdate): void;
  onStream(stream: MediaStream | null): void;
  onError(message: string, fatal: boolean): void;
}

/** Where breathing data comes from: the live SDK, or the offline simulator. */
export interface SignalSource {
  readonly kind: 'live' | 'simulated';
  start(handlers: SourceHandlers): Promise<void>;
  stop(): Promise<void>;
  /** The simulator needs the plan to act out a cooperative person. */
  setSession?(plan: SessionPlan, timeline: Timeline): void;
}
