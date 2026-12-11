// Signal helpers: resampling an irregular trace onto a fixed grid,
// detrending, and correlation. Pure functions, no DOM, easy to test.

export interface Sample {
  /** Seconds on the session clock (epoch seconds in the app). */
  t: number;
  v: number;
}

export interface Resampled {
  values: number[];
  /** Fraction of grid points that had real data within `maxGap` seconds. */
  coverage: number;
}

/**
 * Puts `samples` (sorted by t) on a fixed grid from t0 to t1 at `hz`.
 * Each grid value is the mean of the samples within ±smoothSec/2, a light
 * low-pass that keeps breathing (periods of several seconds) and removes
 * frame-to-frame jitter. Where no sample falls in that window, the value is
 * linearly interpolated. Grid points further than `maxGap` seconds from any
 * sample count as missing and lower `coverage`.
 */
export function resample(
  samples: Sample[],
  t0: number,
  t1: number,
  hz = 10,
  maxGap = 1.0,
  smoothSec = 0.6,
): Resampled {
  const n = Math.max(0, Math.floor((t1 - t0) * hz) + 1);
  const values = new Array<number>(n).fill(0);
  if (n === 0 || samples.length === 0) return { values, coverage: 0 };

  const half = smoothSec / 2;
  let j = 0; // last sample with t <= grid time
  let lo = 0; // first sample inside the smoothing window
  let covered = 0;
  for (let i = 0; i < n; i++) {
    const t = t0 + i / hz;
    while (j < samples.length - 1 && samples[j + 1].t <= t) j++;
    while (lo < samples.length && samples[lo].t < t - half) lo++;

    let sum = 0;
    let count = 0;
    for (let k = lo; k < samples.length && samples[k].t <= t + half; k++) {
      sum += samples[k].v;
      count++;
    }

    const a = samples[j];
    const b = samples[Math.min(j + 1, samples.length - 1)];
    let v: number;
    if (count > 0) v = sum / count;
    else if (t <= samples[0].t) v = samples[0].v;
    else if (t >= samples[samples.length - 1].t) v = samples[samples.length - 1].v;
    else if (b.t === a.t) v = a.v;
    else v = a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t);
    values[i] = v;

    const nearest = Math.min(Math.abs(t - a.t), Math.abs(t - b.t));
    if (nearest <= maxGap) covered++;
  }
  return { values, coverage: covered / n };
}

export function mean(xs: number[]): number {
  if (xs.length === 0) return 0;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

export function std(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) * (x - m);
  return Math.sqrt(s / (xs.length - 1));
}

/** Remove the least-squares straight line from a series. */
export function detrend(xs: number[]): number[] {
  const n = xs.length;
  if (n < 2) return xs.slice();
  const xm = (n - 1) / 2;
  const ym = mean(xs);
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - xm) * (xs[i] - ym);
    den += (i - xm) * (i - xm);
  }
  const slope = den === 0 ? 0 : num / den;
  return xs.map((y, i) => y - (ym + slope * (i - xm)));
}

/** Pearson correlation of two equal-length series. 0 if either is flat. */
export function pearson(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return 0;
  const am = mean(a.slice(0, n));
  const bm = mean(b.slice(0, n));
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - am;
    const db = b[i] - bm;
    sab += da * db;
    saa += da * da;
    sbb += db * db;
  }
  if (saa === 0 || sbb === 0) return 0;
  return sab / Math.sqrt(saa * sbb);
}

export interface LagResult {
  /** Correlation at the best lag (signed). */
  r: number;
  /** Lag in grid steps by which `observed` trails `expected`. */
  lag: number;
}

/**
 * Best correlation between `expected` (length n) and a window of
 * `observed` (length >= n + maxLag) shifted by 0..maxLag steps. The
 * observed trace is allowed to trail the prompt, since people react late
 * and the SDK adds processing delay. Chooses the lag with the largest |r|
 * because the sign of the chest trace is not guaranteed.
 */
export function bestLag(observed: number[], expected: number[], maxLag: number, sign: -1 | 0 | 1 = 0): LagResult {
  const n = expected.length;
  let best: LagResult = { r: 0, lag: 0 };
  // sign 0: either direction counts (|r|). sign -1 or 1: only that direction.
  const score = (r: number) => (sign === 0 ? Math.abs(r) : sign * r);
  let bestScore = -Infinity;
  for (let lag = 0; lag <= maxLag; lag++) {
    if (lag + n > observed.length) break;
    const window = detrend(observed.slice(lag, lag + n));
    const r = pearson(window, expected);
    if (score(r) > bestScore) {
      bestScore = score(r);
      best = { r, lag };
    }
  }
  return best;
}
