// Offline simulator: a modelled breathing trace so the whole flow can be
// tried without a camera or API key. It is clearly labelled in the UI and
// is never used for a real verification.

import type { SessionPlan } from '../../core/challenge';
import { freshSeed, seededRng } from '../../core/random';
import type { Timeline } from '../../core/scorer';
import { Scenario, Subject, makeSubject } from '../../core/simulate';
import type { Sample } from '../../core/signal';
import type { SignalSource, SourceHandlers } from './types';

export class SimSource implements SignalSource {
  readonly kind = 'simulated' as const;
  private timer: ReturnType<typeof setInterval> | null = null;
  private subject: Subject | null = null;
  private idle: Subject;
  private rng = seededRng(freshSeed());
  private lastT = 0;

  constructor(private scenario: Scenario) {
    // Before the plan exists, breathe naturally.
    const dummyPlan: SessionPlan = { seed: 0, baseline: 0, steps: [] };
    this.idle = makeSubject('replay', dummyPlan, { baselineStart: 0, stepStarts: [] }, this.rng);
  }

  setSession(plan: SessionPlan, timeline: Timeline): void {
    this.subject = makeSubject(this.scenario, plan, timeline, this.rng);
  }

  async start(h: SourceHandlers): Promise<void> {
    h.onStream(null);
    this.lastT = Date.now() / 1000;
    let tick = 0;
    this.timer = setInterval(() => {
      const now = Date.now() / 1000;
      const subject = this.subject ?? this.idle;
      const out: Sample[] = [];
      for (let t = this.lastT + 1 / 30; t <= now; t += 1 / 30) out.push({ t, v: subject.at(t) });
      if (out.length) {
        this.lastT = out[out.length - 1].t;
        h.onSamples(out);
      }
      if (tick++ % 10 === 0) {
        h.onValidation({ t: now, ok: true, code: -1, message: 'Simulated person in view.' });
        h.onPulse(70 + 4 * Math.sin(now / 7));
        h.onBreathingRate(14);
      }
    }, 100);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.subject = null;
  }
}
