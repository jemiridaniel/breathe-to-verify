// Synthetic breathing traces for tests and for the app's offline
// simulator mode. These are models, not real data: they check that the
// scoring logic separates a cooperative person from replays, and they let
// you click through the UI without a camera. Thresholds must still be
// tuned on real SmartSpectra recordings.

import { HoldStep, PLAN_LIMITS, PacedStep, SessionPlan, pacerAt } from './challenge';
import { Rng, seededRng, uniform } from './random';
import { Sample } from './signal';
import { Timeline } from './scorer';

export type Scenario =
  | 'live' // a person following the prompts
  | 'replay' // a video of someone breathing naturally, ignoring prompts
  | 'replay_paced' // a video of someone following a different session's prompts
  | 'photo'; // a still image: no breathing movement

export interface Subject {
  /** Trace value at time t (seconds on the session clock). */
  at(t: number): number;
}

function gaussian(rng: Rng): number {
  // Box-Muller
  const u = Math.max(rng(), 1e-12);
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Natural breathing: a slightly irregular sine at 10-18 breaths per minute. */
function naturalBreather(rng: Rng, amp = 1) {
  const bpm = uniform(rng, 10, 18);
  const f = bpm / 60;
  const phase = uniform(rng, 0, 2 * Math.PI);
  const wobble = uniform(rng, 0.05, 0.15);
  const wobbleF = uniform(rng, 0.01, 0.04);
  return (t: number) =>
    amp * Math.sin(2 * Math.PI * f * t + phase + wobble * Math.sin(2 * Math.PI * wobbleF * t) * 6);
}

/** Pacer-following behaviour for a plan, lagging the prompt by `lag` seconds. */
function follower(plan: SessionPlan, timeline: Timeline, rng: Rng, lag: number) {
  // Spoken cues get a faster reaction than the rhythm tone (seen in real runs).
  const voiceLag = uniform(rng, 0.5, 1.8);
  const natural = naturalBreather(rng, 1);
  const pacedAmp = uniform(rng, 1.1, 1.6);
  return (t: number) => {
    for (let i = 0; i < plan.steps.length; i++) {
      const step = plan.steps[i];
      const s = timeline.stepStarts[i];
      if (t < s || t >= s + step.duration) continue;
      if (step.kind === 'paced') {
        return pacedAmp * pacerAt(step as PacedStep, t - s - lag).value;
      }
      const h = step as HoldStep;
      const cue = s + h.leadIn + voiceLag;
      const release = cue + h.hold;
      if (t >= cue && t < release) return 0.6; // chest held still, a little expanded
      return natural(t);
    }
    return natural(t);
  };
}

export function makeSubject(
  scenario: Scenario,
  plan: SessionPlan,
  timeline: Timeline,
  rng: Rng,
  opts: { noise?: number; drift?: number } = {},
): Subject {
  const noise = opts.noise ?? 0.25;
  const drift = opts.drift ?? 0.3;
  const driftF = uniform(rng, 0.005, 0.02);
  const driftPhase = uniform(rng, 0, 2 * Math.PI);

  let clean: (t: number) => number;
  switch (scenario) {
    case 'live':
      // Reaction time plus SDK smoothing: real sessions showed about 2.5 s or more.
      clean = follower(plan, timeline, rng, uniform(rng, 0.5, 4.0));
      break;
    case 'replay':
      clean = naturalBreather(rng, 1);
      break;
    case 'replay_paced': {
      // Someone who followed an earlier, different session.
      const other = planLike(plan, seededRng(Math.floor(rng() * 2 ** 32)));
      clean = follower(other, timeline, rng, uniform(rng, 0.5, 4.0));
      break;
    }
    case 'photo':
      clean = () => 0;
      break;
  }

  // SmartSpectra's chest trace goes down on an inhale, so the model does too.
  return {
    at: (t: number) =>
      -clean(t) + drift * Math.sin(2 * Math.PI * driftF * t + driftPhase) + noise * gaussian(rng),
  };
}

/** A plan with the same shape but freshly randomised timings. */
function planLike(plan: SessionPlan, rng: Rng): SessionPlan {
  const steps = plan.steps.map((s) => {
    if (s.kind === 'paced') {
      const breaths = s.breaths.map(() => ({
        inhale: Math.round(uniform(rng, PLAN_LIMITS.inhale[0], PLAN_LIMITS.inhale[1]) * 10) / 10,
        exhale: Math.round(uniform(rng, PLAN_LIMITS.exhale[0], PLAN_LIMITS.exhale[1]) * 10) / 10,
      }));
      return { kind: 'paced' as const, breaths, duration: breaths.reduce((a, b) => a + b.inhale + b.exhale, 0) };
    }
    const leadIn = Math.round(uniform(rng, PLAN_LIMITS.leadIn[0], PLAN_LIMITS.leadIn[1]) * 10) / 10;
    return { ...s, leadIn, duration: leadIn + s.hold + s.recovery };
  });
  return { ...plan, steps };
}

/** Build the timeline a session runner would produce for `plan` starting at t0. */
export function timelineFor(plan: SessionPlan, t0: number): Timeline {
  const stepStarts: number[] = [];
  let t = t0 + plan.baseline;
  for (const s of plan.steps) {
    stepStarts.push(t);
    t += s.duration;
  }
  return { baselineStart: t0, stepStarts };
}

/** Sample a subject at `hz` with slight timing jitter, as the SDK would deliver it. */
export function sampleSubject(subject: Subject, t0: number, t1: number, hz: number, rng: Rng): Sample[] {
  const out: Sample[] = [];
  for (let t = t0; t <= t1; t += 1 / hz) {
    const tj = t + uniform(rng, -0.004, 0.004);
    out.push({ t: tj, v: subject.at(tj) });
  }
  return out;
}
