// Scoring: did the live breathing trace follow this session's prompts?
//
// Every threshold lives in DEFAULT_THRESHOLDS so it can be tuned against
// real recordings without touching the logic.

import { HoldStep, PacedStep, SessionPlan, pacerAt } from './challenge';
import { Sample, bestLag, detrend, pearson, resample, std } from './signal';

export interface Thresholds {
  /**
   * Direction of the chest trace relative to the prompt. SmartSpectra's
   * upperTrace goes DOWN on an inhale (r < 0 in every real run), so -1.
   * 0 accepts either direction, which lets a mismatched rhythm line up
   * "upside down" at the wrong delay.
   */
  traceSign: -1 | 0 | 1;
  /** Minimum correlation between the trace and the prompt, in that direction. */
  minCorr: number;
  /** Minimum correlation in each half of the rhythm, at the overall best delay. */
  minHalfCorr: number;
  /** Largest delay (s) allowed between the prompt and the trace. */
  maxLagSec: number;
  /** Hold-window variability must fall to at most this fraction of baseline. */
  holdMaxRatio: number;
  /** Recovery-window variability must return to at least this fraction of baseline. */
  recoveryMinRatio: number;
  /** Seconds after the hold cue before stillness is expected. */
  holdSettleSec: number;
  /** Shortest and longest reaction delay searched for the spoken hold cues. */
  holdDelayMin: number;
  holdDelayMax: number;
  /** Seconds trimmed from the end of the stillness window. */
  holdEndTrimSec: number;
  /** Seconds before the hold cue that must still show breathing. */
  preCueSec: number;
  /** Pre-cue variability must be at least this fraction of baseline. */
  preMinRatio: number;
  /** Minimum fraction of a window with real trace data nearby. */
  minCoverage: number;
  /** Minimum fraction of validation reports that were OK during a window. */
  minValidOk: number;
  /** Grid rate for resampling, in Hz. */
  gridHz: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  traceSign: -1,
  minCorr: 0.7,
  minHalfCorr: 0.6,
  maxLagSec: 5.0,
  holdMaxRatio: 0.3,
  recoveryMinRatio: 0.5,
  holdSettleSec: 1.5,
  holdEndTrimSec: 1.0,
  holdDelayMin: 0.5,
  holdDelayMax: 2.0,
  preCueSec: 3.5,
  preMinRatio: 0.1,
  minCoverage: 0.8,
  minValidOk: 0.7,
  gridHz: 10,
};

export type StepStatus = 'pass' | 'fail' | 'retry';

export interface ValidationEvent {
  t: number;
  ok: boolean;
}

export interface BaselineResult {
  kind: 'baseline';
  status: StepStatus;
  reason: string;
  coverage: number;
  validOk: number;
  /** Detrended trace variability during normal breathing (trace units). */
  restStd: number;
  score: number;
}

export interface PacedResult {
  kind: 'paced';
  status: StepStatus;
  reason: string;
  coverage: number;
  validOk: number;
  r: number;
  /** Correlation of the weaker half of the window, at the same delay and sign. */
  halfR: number;
  lagSec: number;
  score: number;
  /** Expected and observed series on the grid, for the overlay chart. */
  expected: number[];
  observed: number[];
}

export interface HoldResult {
  kind: 'hold';
  status: StepStatus;
  reason: string;
  coverage: number;
  validOk: number;
  /** Variability just before the cue, as a fraction of baseline. */
  preRatio: number;
  holdRatio: number;
  recoveryRatio: number;
  /** Reaction delay to the spoken cues that gave the stillest hold (s). */
  delaySec: number;
  score: number;
  observed: number[];
  /** Grid indices where the hold starts and ends, for the chart. */
  holdFrom: number;
  holdTo: number;
}

export type StepResult = PacedResult | HoldResult;

export type Verdict = 'verified' | 'not_verified' | 'retry';

export interface SessionResult {
  verdict: Verdict;
  /** 0..1, the weakest step's score when verified, otherwise 0. */
  confidence: number;
  baseline: BaselineResult;
  steps: StepResult[];
  thresholds: Thresholds;
}

/** When each part of the plan began, on the same clock as the samples. */
export interface Timeline {
  baselineStart: number;
  stepStarts: number[];
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export function validOkFraction(events: ValidationEvent[], t0: number, t1: number): number {
  const inside = events.filter((e) => e.t >= t0 && e.t <= t1);
  if (inside.length === 0) {
    // No report inside the window: carry the most recent earlier state.
    const before = events.filter((e) => e.t < t0);
    return before.length > 0 && before[before.length - 1].ok ? 1 : 0;
  }
  return inside.filter((e) => e.ok).length / inside.length;
}

function windowStd(samples: Sample[], t0: number, t1: number, th: Thresholds, removeTrend = true) {
  const rs = resample(samples, t0, t1, th.gridHz);
  return { s: std(removeTrend ? detrend(rs.values) : rs.values), coverage: rs.coverage, values: rs.values };
}

export function scoreBaseline(
  samples: Sample[],
  validation: ValidationEvent[],
  start: number,
  duration: number,
  th: Thresholds = DEFAULT_THRESHOLDS,
): BaselineResult {
  // Skip the first two seconds while the person settles.
  const t0 = start + Math.min(2, duration / 4);
  const t1 = start + duration;
  const { s, coverage } = windowStd(samples, t0, t1, th);
  const validOk = validOkFraction(validation, t0, t1);
  const base = { kind: 'baseline' as const, coverage, validOk, restStd: s };
  if (validOk < th.minValidOk) return { ...base, status: 'retry', reason: 'Framing was not stable', score: 0 };
  if (coverage < th.minCoverage) return { ...base, status: 'retry', reason: 'Not enough breathing data', score: 0 };
  if (s === 0) return { ...base, status: 'fail', reason: 'No breathing movement detected', score: 0 };
  return { ...base, status: 'pass', reason: 'Breathing detected', score: 1 };
}

export function scorePaced(
  samples: Sample[],
  validation: ValidationEvent[],
  step: PacedStep,
  start: number,
  th: Thresholds = DEFAULT_THRESHOLDS,
): PacedResult {
  const n = Math.floor(step.duration * th.gridHz) + 1;
  const expected = Array.from({ length: n }, (_, i) => pacerAt(step, i / th.gridHz).value);
  const maxLag = Math.round(th.maxLagSec * th.gridHz);
  const rs = resample(samples, start, start + step.duration + th.maxLagSec, th.gridHz);
  const validOk = validOkFraction(validation, start, start + step.duration);
  const { r, lag } = bestLag(rs.values, expected, maxLag, th.traceSign);
  const lagSec = lag / th.gridHz;
  const observedAligned = detrend(rs.values.slice(lag, lag + n));
  // Flip the trace into the prompt's direction for the half checks and the chart.
  const flip = th.traceSign !== 0 ? th.traceSign < 0 : r < 0;
  const observed = flip ? observedAligned.map((v) => -v) : observedAligned;
  const directed = th.traceSign === 0 ? Math.abs(r) : th.traceSign * r;

  // A rhythm from another session can line up by chance over part of the
  // window. A person following THIS rhythm matches all the way through, so
  // both halves must match at the same delay and sign.
  const mid = Math.floor(n / 2);
  const firstHalf = pearson(detrend(observed.slice(0, mid)), expected.slice(0, mid));
  const secondHalf = pearson(detrend(observed.slice(mid)), expected.slice(mid));
  const halfR = Math.min(firstHalf, secondHalf);

  const score = clamp01((Math.min(directed, halfR) - 0.3) / (0.9 - 0.3));
  const base = { kind: 'paced' as const, coverage: rs.coverage, validOk, r, halfR, lagSec, score, expected, observed };

  if (validOk < th.minValidOk) return { ...base, status: 'retry', reason: 'Moved out of frame during the rhythm' };
  if (rs.coverage < th.minCoverage) return { ...base, status: 'retry', reason: 'Signal dropped during the rhythm' };
  if (directed < th.minCorr || halfR < th.minHalfCorr) {
    return {
      ...base,
      status: 'fail',
      reason: `Breathing did not follow the rhythm (match ${pct(Math.max(directed, 0))}, weakest half ${pct(Math.max(halfR, 0))})`,
    };
  }
  return { ...base, status: 'pass', reason: `Breathing followed the rhythm (match ${pct(directed)}, delay ${lagSec.toFixed(1)} s)` };
}

export function scoreHold(
  samples: Sample[],
  validation: ValidationEvent[],
  step: HoldStep,
  start: number,
  restStd: number,
  th: Thresholds = DEFAULT_THRESHOLDS,
): HoldResult {
  // People react to the spoken "Hold your breath" / "Breathe again" within
  // about a second, much faster than they track the smooth rhythm tone. So
  // the hold step searches its own short delay range and keeps the one where
  // the trace is stillest. The range is narrow (holdDelayMin..holdDelayMax),
  // so a recording with a different hold time still falls outside it.
  let best = { d: th.holdDelayMin, holdS: Infinity, holdCov: 0 };
  for (let d = th.holdDelayMin; d <= th.holdDelayMax + 1e-9; d += 1 / th.gridHz) {
    const cueD = start + step.leadIn + d;
    const w = windowStd(samples, cueD + th.holdSettleSec, cueD + step.hold - th.holdEndTrimSec, th);
    if (w.s < best.holdS) best = { d, holdS: w.s, holdCov: w.coverage };
  }
  const delaySec = best.d;
  const cue = start + step.leadIn + delaySec;
  const release = cue + step.hold;
  const whole = resample(samples, start, start + step.duration + th.holdDelayMax, th.gridHz);
  // Not frozen just before the cue. Only the mean is removed: detrending a
  // window shorter than a breath would erase the movement we look for.
  const pre = windowStd(samples, cue - th.preCueSec, cue, th, false);
  const rec = windowStd(samples, release, release + step.recovery, th, false);
  const validOk = validOkFraction(validation, start, start + step.duration + delaySec);
  const preRatio = restStd > 0 ? pre.s / restStd : 0;
  const holdRatio = restStd > 0 ? best.holdS / restStd : Infinity;
  const recoveryRatio = restStd > 0 ? rec.s / restStd : 0;
  const holdScore = clamp01((0.8 - holdRatio) / (0.8 - 0.2));
  const recScore = clamp01(recoveryRatio / Math.max(th.recoveryMinRatio, 1e-9));
  const preScore = clamp01(preRatio / Math.max(th.preMinRatio, 1e-9));
  const score = Math.min(holdScore, recScore, preScore);
  const coverage = Math.min(pre.coverage, best.holdCov, rec.coverage);
  const base = {
    kind: 'hold' as const,
    coverage,
    validOk,
    preRatio,
    holdRatio,
    recoveryRatio,
    delaySec,
    score,
    observed: detrend(whole.values),
    holdFrom: Math.round((step.leadIn + delaySec) * th.gridHz),
    holdTo: Math.round((step.leadIn + delaySec + step.hold) * th.gridHz),
  };

  if (validOk < th.minValidOk) return { ...base, status: 'retry', reason: 'Moved out of frame during the hold' };
  if (coverage < th.minCoverage) return { ...base, status: 'retry', reason: 'Signal dropped during the hold' };
  if (preRatio < th.preMinRatio) {
    return { ...base, status: 'fail', reason: 'Breathing stopped before the cue' };
  }
  if (holdRatio > th.holdMaxRatio) {
    return { ...base, status: 'fail', reason: `Breathing did not stop on cue (${pct(holdRatio)} of normal movement)` };
  }
  if (recoveryRatio < th.recoveryMinRatio) {
    return { ...base, status: 'fail', reason: 'Breathing did not resume after release' };
  }
  return {
    ...base,
    status: 'pass',
    reason: `Held on cue (${pct(holdRatio)} of normal movement, reaction ${delaySec.toFixed(1)} s) and recovered`,
  };
}

export function scoreSession(
  plan: SessionPlan,
  timeline: Timeline,
  samples: Sample[],
  validation: ValidationEvent[],
  th: Thresholds = DEFAULT_THRESHOLDS,
): SessionResult {
  const sorted = samples.slice().sort((a, b) => a.t - b.t);
  const baseline = scoreBaseline(sorted, validation, timeline.baselineStart, plan.baseline, th);
  const steps: StepResult[] = plan.steps.map((step, i) =>
    step.kind === 'paced'
      ? scorePaced(sorted, validation, step, timeline.stepStarts[i], th)
      : scoreHold(sorted, validation, step, timeline.stepStarts[i], baseline.restStd, th),
  );
  const all = [baseline.status, ...steps.map((s) => s.status)];
  let verdict: Verdict = 'verified';
  if (all.includes('fail')) verdict = 'not_verified';
  else if (all.includes('retry')) verdict = 'retry';
  const confidence = verdict === 'verified' ? Math.min(...steps.map((s) => s.score)) : 0;
  return { verdict, confidence, baseline, steps, thresholds: th };
}

function pct(x: number): string {
  return `${Math.round(x * 100)}%`;
}
