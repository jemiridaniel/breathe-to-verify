// Simulation tests: a cooperative person should pass, replays and photos
// should not. These use modelled traces, so they check the logic, not the
// real-world error rates. Tune thresholds on real recordings.

import { describe, expect, it } from 'vitest';
import { planSession } from '../src/core/challenge';
import { seededRng } from '../src/core/random';
import { scoreSession, ValidationEvent } from '../src/core/scorer';
import { Scenario, makeSubject, sampleSubject, timelineFor } from '../src/core/simulate';

const ALL_OK: ValidationEvent[] = [{ t: 0, ok: true }];

function verifiedRate(scenario: Scenario, n: number, includeHold: boolean, noise = 0.35): number {
  let verified = 0;
  for (let i = 0; i < n; i++) {
    const rng = seededRng(1000 + i);
    const plan = planSession(rng, i, { includeHold });
    const tl = timelineFor(plan, 1000);
    const subject = makeSubject(scenario, plan, tl, rng, { noise });
    const end = tl.stepStarts[tl.stepStarts.length - 1] + plan.steps[plan.steps.length - 1].duration + 6;
    const samples = sampleSubject(subject, 1000, end, 30, rng);
    if (scoreSession(plan, tl, samples, ALL_OK).verdict === 'verified') verified++;
  }
  return verified / n;
}

describe('session scoring (simulated)', () => {
  for (const includeHold of [true, false]) {
    const label = includeHold ? 'with breath hold' : 'with second paced round';

    it(`verifies a person following the prompts, ${label}`, () => {
      expect(verifiedRate('live', 100, includeHold)).toBeGreaterThanOrEqual(0.95);
    });

    it(`rejects a replay of natural breathing, ${label}`, () => {
      expect(verifiedRate('replay', 100, includeHold)).toBeLessThanOrEqual(0.02);
    });

    it(`mostly rejects a replay of someone doing a different session, ${label}`, () => {
      expect(verifiedRate('replay_paced', 100, includeHold)).toBeLessThanOrEqual(0.08);
    });

    it(`rejects a still photo, ${label}`, () => {
      expect(verifiedRate('photo', 50, includeHold)).toBe(0);
    });
  }

  it('asks for a retry, not a failure, when framing is lost', () => {
    const rng = seededRng(7);
    const plan = planSession(rng, 7, { includeHold: true });
    const tl = timelineFor(plan, 1000);
    const subject = makeSubject('live', plan, tl, rng);
    const end = tl.stepStarts[1] + plan.steps[1].duration + 6;
    const samples = sampleSubject(subject, 1000, end, 30, rng);
    const lost: ValidationEvent[] = [{ t: 999, ok: false }];
    expect(scoreSession(plan, tl, samples, lost).verdict).toBe('retry');
  });

  it('asks for a retry when the signal drops out', () => {
    const rng = seededRng(8);
    const plan = planSession(rng, 8, { includeHold: false });
    const tl = timelineFor(plan, 1000);
    const subject = makeSubject('live', plan, tl, rng);
    // Only the baseline arrives; nothing during the challenges.
    const samples = sampleSubject(subject, 1000, 1000 + plan.baseline, 30, rng);
    expect(scoreSession(plan, tl, samples, ALL_OK).verdict).toBe('retry');
  });
});
