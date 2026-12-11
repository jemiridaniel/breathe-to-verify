// Session planning: which prompts the person gets, and the exact timing.
//
// The defence against replays is that the plan is random per session:
// every breath in the paced rhythm has its own inhale and exhale length,
// and the breath hold starts after a random lead-in. A recording made
// earlier cannot follow a rhythm that did not exist when it was made.

import { Rng, uniform } from './random';

export interface Breath {
  /** Inhale length in seconds. */
  inhale: number;
  /** Exhale length in seconds. */
  exhale: number;
}

export interface PacedStep {
  kind: 'paced';
  breaths: Breath[];
  /** Total length in seconds (sum of all inhales and exhales). */
  duration: number;
}

export interface HoldStep {
  kind: 'hold';
  /** Normal breathing before the cue, in seconds (random). */
  leadIn: number;
  /** Breath-hold length in seconds. */
  hold: number;
  /** Normal breathing after release, in seconds. */
  recovery: number;
  duration: number;
}

export type Step = PacedStep | HoldStep;

export interface SessionPlan {
  seed: number;
  /** Seconds of normal breathing at the start. */
  baseline: number;
  steps: Step[];
}

export interface PlanOptions {
  /** If false, a second paced round replaces the breath hold. */
  includeHold: boolean;
  /** Breaths in the first paced round. */
  breaths?: number;
}

export const PLAN_LIMITS = {
  baseline: 10,
  inhale: [1.5, 4.5] as const,
  exhale: [2.0, 6.0] as const,
  leadIn: [3.0, 9.0] as const,
  hold: 6,
  recovery: 6,
};

export function makePacedStep(rng: Rng, count: number): PacedStep {
  const breaths: Breath[] = [];
  for (let i = 0; i < count; i++) {
    breaths.push({
      inhale: round1(uniform(rng, PLAN_LIMITS.inhale[0], PLAN_LIMITS.inhale[1])),
      exhale: round1(uniform(rng, PLAN_LIMITS.exhale[0], PLAN_LIMITS.exhale[1])),
    });
  }
  const duration = breaths.reduce((s, b) => s + b.inhale + b.exhale, 0);
  return { kind: 'paced', breaths, duration };
}

export function makeHoldStep(rng: Rng): HoldStep {
  const leadIn = round1(uniform(rng, PLAN_LIMITS.leadIn[0], PLAN_LIMITS.leadIn[1]));
  const { hold, recovery } = PLAN_LIMITS;
  return { kind: 'hold', leadIn, hold, recovery, duration: leadIn + hold + recovery };
}

export function planSession(rng: Rng, seed: number, opts: PlanOptions): SessionPlan {
  const steps: Step[] = [makePacedStep(rng, opts.breaths ?? 6)];
  steps.push(opts.includeHold ? makeHoldStep(rng) : makePacedStep(rng, 4));
  return { seed, baseline: PLAN_LIMITS.baseline, steps };
}

export type PacerPhase = 'inhale' | 'exhale' | 'done';

/**
 * Expected chest movement for a paced step at `t` seconds after it starts.
 * Returns a value in [-1, 1]: rises smoothly from -1 to 1 over each inhale
 * and falls from 1 to -1 over each exhale.
 */
export function pacerAt(step: PacedStep, t: number): { value: number; phase: PacerPhase; breath: number } {
  if (t < 0) return { value: -1, phase: 'inhale', breath: 0 };
  let start = 0;
  for (let i = 0; i < step.breaths.length; i++) {
    const b = step.breaths[i];
    if (t < start + b.inhale) {
      const x = (t - start) / b.inhale;
      return { value: -Math.cos(Math.PI * x), phase: 'inhale', breath: i };
    }
    start += b.inhale;
    if (t < start + b.exhale) {
      const x = (t - start) / b.exhale;
      return { value: Math.cos(Math.PI * x), phase: 'exhale', breath: i };
    }
    start += b.exhale;
  }
  return { value: -1, phase: 'done', breath: step.breaths.length };
}

/** Total plan length in seconds, baseline included. */
export function planDuration(plan: SessionPlan): number {
  return plan.baseline + plan.steps.reduce((s, st) => s + st.duration, 0);
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}
